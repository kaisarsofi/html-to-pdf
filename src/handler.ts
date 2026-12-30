/**
 * A ready-made server endpoint for `requestPdf()`: receives the measured page, checks it, writes the
 * PDF and answers with it (or with a link, when you store it). One line in most frameworks:
 *
 *   // Next.js (app/api/pdf/route.ts), Hono, Bun, Deno, Cloudflare Workers
 *   export const POST = createPdfHandler();
 *
 *   // Express, Node's http, Fastify, NestJS
 *   app.post('/api/pdf', nodePdfHandler());
 */

import type { PdfResult } from "./config.js";
import { DEFAULT_MAX_BODY_BYTES, LayoutError, limitOf, resolveLimits, type LayoutLimits } from "./core/limits.js";
import type { PdfPoolError } from "./core/pool-error.js";
import type { PdfPool } from "./node-pool.js";
import { renderLayout, type RenderLayoutOptions } from "./render-layout.js";
import { pdfFileName, pdfKey, renderKeyParts } from "./store-pdf.js";

/** What a stored PDF answers with: at least its link, plus anything you add. */
export type StoredPdf = { url: string } & Record<string, unknown>;

export type PdfHandlerOptions<Req> = {
  /**
   * Who may make PDFs. Return false to answer 401. Checked before the body is read. Without it,
   * anyone who can reach the route can make PDFs: put the route behind your login, or use this.
   */
  authorize?: (request: Req) => boolean | Promise<boolean>;
  /**
   * The options of this request's PDF: what only the server decides. `fields` (values the user
   * must not change, such as prices), a password, a fixed footer, limits.
   */
  options?: (request: Req) => RenderLayoutOptions | Promise<RenderLayoutOptions>;
  /**
   * How much a page may ask for, on every request: pages, images, text. Raise, lower, or switch off
   * with `Infinity`; see `DEFAULT_LIMITS`. `options(request).limits` wins over these, one by one.
   */
  limits?: LayoutLimits;
  /**
   * Store the PDF and answer with its link, instead of sending the PDF back. `key` names the PDF by
   * its content and options, so the same document gets the same key.
   */
  save?: (pdf: PdfResult, context: { key: string; request: Req }) => Promise<StoredPdf>;
  /** The stored PDF with this key, if there is one: it is answered without writing it again. */
  find?: (key: string, context: { request: Req }) => Promise<StoredPdf | null | undefined>;
  /** The downloaded file's name when the PDF itself is sent back. Default "document.pdf". */
  filename?: string | ((request: Req) => string);
  /** Largest request body as sent (gzipped), in bytes. Default 30 MB. `Infinity` for any size. */
  maxBodyBytes?: number;
  /**
   * Where the PDFs are written. By default, on Node, on worker threads that the package starts, so
   * that a long PDF does not hold up other requests. `false`: on the thread the handler runs on. Or
   * a pool of your own, from `createPdfPool()` (`/node-pool`).
   */
  pool?: PdfPool | false;
  /** PDFs written at once; more wait their turn. Default 4; with a `pool` of your own, as many as it has threads. */
  concurrency?: number;
  /**
   * Requests that may wait for a turn; past that the answer is 503. Default 64. With a `pool` of your own, its
   * `maxQueue` counts, and this one only if you set `concurrency`.
   */
  maxQueue?: number;
  /** Told about every failure that is not the client's fault (answered 500). */
  onError?: (error: unknown, request: Req) => void;
};

/** The parts of an answer, for any framework. */
export type PdfAnswer = { status: number; headers: Record<string, string>; body: Uint8Array | string };

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const tooLarge = (max: number) => new HttpError(413, `The page is larger than the ${max} bytes this server accepts (maxBodyBytes).`);

const BUSY = "The server is busy; try again shortly.";

const json = (status: number, value: unknown): PdfAnswer => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  body: JSON.stringify(value),
});

/** By name: a bundler may give /server and /node-pool a copy of the class each, which `instanceof` tells apart. */
const isNamed = <E extends Error>(error: unknown, name: string): error is E => error instanceof Error && error.name === name;

/** Runs at most `limit` jobs at once and lets at most `maxQueue` wait. */
function createGate(limit: number, maxQueue: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      if (waiting.length >= maxQueue) throw new HttpError(503, BUSY);
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    active++;
    try {
      return await job();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

/**
 * The handler itself, framework-free: give it the request's body and the request (passed to your
 * callbacks), get the answer to send. `createPdfHandler` and `nodePdfHandler` are this plus reading
 * and writing HTTP.
 */
export function createPdfResponder<Req>(options: PdfHandlerOptions<Req> = {}) {
  // Checked now, so that a mistake shows when the server starts.
  const maxBodyBytes = limitOf("maxBodyBytes", options.maxBodyBytes, DEFAULT_MAX_BODY_BYTES);
  const limits = resolveLimits(options.limits);
  // A pool of the caller's has its own turns and queue.
  const gate = createGate(
    Math.max(1, limitOf("concurrency", options.concurrency, options.pool ? Infinity : 4)),
    limitOf("maxQueue", options.maxQueue, 64),
  );

  const authorize = async (request: Req): Promise<PdfAnswer | null> => {
    try {
      if (options.authorize && !(await options.authorize(request))) {
        return json(401, { error: "Not allowed to make PDFs." });
      }
    } catch (error) {
      // Never let it escape: in Node's http and Express 4 an unhandled rejection ends the process.
      options.onError?.(error, request);
      return json(500, { error: "The PDF could not be made." });
    }
    return null;
  };

  const respond = async (body: Uint8Array, request: Req): Promise<PdfAnswer> => {
    try {
      if (!body.byteLength) throw new LayoutError("the request has no body");
      if (body.byteLength > maxBodyBytes) throw tooLarge(maxBodyBytes);
      const render = (await options.options?.(request)) ?? {};
      // Everything that decides the PDF: the page, and the options only the server knows.
      const key = await pdfKey(body, ...renderKeyParts(render));
      if (options.save) {
        const existing = await options.find?.(key, { request });
        if (existing) return json(200, existing);
      }
      const pdf = await gate(() =>
        renderLayout(body, { ...(options.pool !== undefined ? { pool: options.pool } : {}), ...render, limits: resolveLimits(limits, render.limits) }),
      );
      if (options.save) return json(200, await options.save(pdf, { key, request }));
      const name =
        typeof options.filename === "function" ? options.filename(request) : (options.filename ?? "document.pdf");
      return {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-disposition": `attachment; filename="${pdfFileName(name.replace(/\.pdf$/i, ""))}"`,
          "content-length": String(pdf.bytes.byteLength),
          "cache-control": "no-store",
          "x-pdf-pages": String(pdf.pageCount),
        },
        body: pdf.bytes,
      };
    } catch (error) {
      if (isNamed<LayoutError>(error, "LayoutError")) return json(400, { error: error.message });
      if (error instanceof HttpError) return json(error.status, { error: error.message });
      if (isNamed<PdfPoolError>(error, "PdfPoolError") && (error.code === "busy" || error.code === "closed")) return json(503, { error: BUSY });
      options.onError?.(error, request);
      // Never the error itself: it may hold paths or other details of the server.
      return json(500, { error: "The PDF could not be made." });
    }
  };

  return { authorize, respond, maxBodyBytes };
}

/** Reads a web request's body, up to `max` bytes. */
async function readWebBody(request: Request, max: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length"));
  if (declared > max) throw tooLarge(max);
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw tooLarge(max);
    }
    chunks.push(value);
  }
  return concat(chunks, total);
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return all;
}

const toResponse = (a: PdfAnswer) => new Response(a.body as BodyInit, { status: a.status, headers: a.headers });

/**
 * An endpoint for runtimes with web requests: Next.js route handlers, Hono, Bun, Deno, Cloudflare
 * Workers, Remix, SvelteKit, Astro.
 *
 *   export const POST = createPdfHandler({ authorize: (req) => isSignedIn(req) });
 */
export function createPdfHandler(
  options: PdfHandlerOptions<Request> = {},
): (request: Request) => Promise<Response> {
  const responder = createPdfResponder(options);
  return async (request) => {
    if (request.method !== "POST") return toResponse(json(405, { error: "Use POST." }));
    const denied = await responder.authorize(request);
    if (denied) return toResponse(denied);
    let body: Uint8Array;
    try {
      body = await readWebBody(request, responder.maxBodyBytes);
    } catch (error) {
      if (error instanceof HttpError) return toResponse(json(error.status, { error: error.message }));
      return toResponse(json(400, { error: "The body could not be read." }));
    }
    return toResponse(await responder.respond(body, request));
  };
}

/** The parts of Node's IncomingMessage the handler uses (Express, Fastify and Nest requests have them). */
type NodeRequest = AsyncIterable<Uint8Array | string> & {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  /** set by a body parser (express.raw, Fastify with acceptLayouts) */
  body?: unknown;
  /** a Fastify request's Node request */
  raw?: NodeRequest;
};
type NodeResponse = {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: Uint8Array | string): unknown;
  /** a Fastify reply's Node response, and the reply's own way of answering */
  raw?: NodeResponse;
  code?: (status: number) => unknown;
  header?: (name: string, value: string) => unknown;
  send?: (body: Uint8Array) => unknown;
};

async function readNodeBody(req: NodeRequest, max: number): Promise<Uint8Array> {
  // Already read by a body parser.
  if (req.body instanceof Uint8Array) return req.body;
  if (req.body instanceof ArrayBuffer) return new Uint8Array(req.body);
  if (req.body !== undefined && req.body !== null && typeof req.body !== "object") {
    return new TextEncoder().encode(String(req.body));
  }
  if (req.body && typeof req.body === "object" && Object.keys(req.body).length) {
    throw new HttpError(400, "A JSON body parser read the page first. Send it as application/octet-stream.");
  }
  const declared = Number(req.headers["content-length"]);
  if (declared > max) throw tooLarge(max);
  const source = req.raw ?? req;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of source) {
    const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
    total += bytes.byteLength;
    if (total > max) throw tooLarge(max);
    chunks.push(bytes);
  }
  return concat(chunks, total);
}

/**
 * An endpoint for Node servers: Express, Node's http, Koa-style middleware, Fastify and NestJS. Reads
 * the body itself, so no body parser is needed (one that already read it is fine too).
 *
 *   app.post('/api/pdf', nodePdfHandler({ authorize: (req) => !!req.user }));
 *
 *   // Fastify: acceptLayouts(app), then
 *   app.post('/api/pdf', nodePdfHandler());
 */
export function nodePdfHandler<Req extends NodeRequest = NodeRequest>(
  options: PdfHandlerOptions<Req> = {},
): (req: Req, res: NodeResponse) => Promise<void> {
  const responder = createPdfResponder(options);
  return async (req, reply) => {
    let answer: PdfAnswer | null =
      req.method === "POST" ? await responder.authorize(req) : json(405, { error: "Use POST." });
    if (!answer) {
      try {
        answer = await responder.respond(await readNodeBody(req, responder.maxBodyBytes), req);
      } catch (error) {
        answer =
          error instanceof HttpError
            ? json(error.status, { error: error.message })
            : json(400, { error: "The body could not be read." });
      }
    }
    if (reply.raw && reply.code && reply.header && reply.send) {
      // A Fastify reply: answered through it, so that headers set by hooks and plugins (CORS,
      // cookies) are sent. Bytes, so that no serializer touches the body.
      reply.code(answer.status);
      for (const [name, value] of Object.entries(answer.headers)) reply.header(name, value);
      await reply.send(typeof answer.body === "string" ? new TextEncoder().encode(answer.body) : answer.body);
      return;
    }
    const res = reply.raw ?? reply;
    res.statusCode = answer.status;
    for (const [name, value] of Object.entries(answer.headers)) res.setHeader(name, value);
    res.end(answer.body);
  };
}
