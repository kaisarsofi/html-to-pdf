/**
 * The setup around `renderLayout()` that most servers repeat: name a PDF by its content, store it
 * once, and hand back the stored one next time.
 */

import type { PdfResult } from "./config.js";
import { LAYOUT_CONTENT_TYPE } from "./core/upload.js";
import { DEFAULT_MAX_BODY_BYTES, LayoutError, limitOf } from "./core/limits.js";
import { nativeFontTools } from "./fonts/native.js";
import type { PdfPool } from "./node-pool.js";
import { renderLayout, type RenderLayoutOptions } from "./render-layout.js";
import { VERSION } from "./version.js";

async function sha256(bytes: Uint8Array): Promise<string> {
  const native = await nativeFontTools();
  if (native) return native.sha256(bytes);
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Names a PDF by everything that decides its content: the measured page, this package's version, and
 * whatever else you render it with (`parts`: a title, a watermark). The same input always gives the
 * same 64 hex characters, so an unchanged document is one stored file.
 */
export async function pdfKey(
  layout: Uint8Array | ArrayBuffer | string,
  ...parts: (string | number | boolean | null)[]
): Promise<string> {
  const encoder = new TextEncoder();
  const head = encoder.encode(JSON.stringify([VERSION, ...parts]));
  const body = typeof layout === "string" ? encoder.encode(layout) : new Uint8Array(layout);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return sha256(all);
}

/** The `parts` of a key for what only the server decides: its fields and config. */
export function renderKeyParts(render: RenderLayoutOptions): (string | boolean)[] {
  return [
    JSON.stringify(render.fields ?? null),
    JSON.stringify(render.config ?? null),
    render.ignoreLayoutConfig ?? false,
  ];
}

/**
 * A file name safe in any storage path or header: `pdfFileName('Kashmir – 5 days')` is `Kashmir-5-days.pdf`.
 * Cut to `maxLength` characters before the extension: most file systems take 255 in all.
 */
export function pdfFileName(title: string, fallback = "document", maxLength = 100): string {
  const max = limitOf("maxLength", maxLength, 100);
  const name = title
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return `${name || fallback}.pdf`;
}

export type StorePdfOptions<T> = Omit<RenderLayoutOptions, "config"> & {
  config?: RenderLayoutOptions["config"];
  /** Shown by PDF viewers. Yours, not the browser's: it replaces the title the page was sent with. */
  title: string;
  /** The stored PDF with this key (a link, a record), or null when there is none yet. */
  find(key: string): Promise<T | null | undefined>;
  /** Write the PDF on a worker thread: a pool from `createPdfPool()` (`/node-pool`, Node only). */
  pool?: Pick<PdfPool, "renderLayout">;
  /** Stores a new PDF and returns what `find` would now return for it. */
  save(key: string, pdf: PdfResult): Promise<T>;
};

/**
 * Writes the PDF of a measured page and stores it, or returns the one already stored when nothing has
 * changed since:
 *
 *   const { key, stored } = await storePdf(body, {
 *     title: invoice.number,
 *     find: (key) => bucket.linkTo(`invoices/${key}.pdf`),
 *     save: (key, { bytes }) => bucket.put(`invoices/${key}.pdf`, bytes),
 *   });
 *
 * Throws `LayoutError` for a body that is not a valid layout: answer 400. The key covers the page, the
 * title, `fields`, `config`, `ignoreLayoutConfig` and this package's version; if you also vary `fonts` or
 * other options between calls, put what varies in the path you store under.
 */
export async function storePdf<T>(
  layout: Uint8Array | ArrayBuffer | string,
  options: StorePdfOptions<T>,
): Promise<{ key: string; stored: T; created: boolean }> {
  const { title, find, save, config, pool, ...render } = options;
  const isBody =
    typeof layout === "string" || layout instanceof Uint8Array || layout instanceof ArrayBuffer;
  const size = isBody ? (typeof layout === "string" ? layout.length : layout.byteLength) : 0;
  if (!size) throw new LayoutError("the request has no body");

  const key = await pdfKey(layout, title, ...renderKeyParts({ ...render, ...(config ? { config } : {}) }));
  const existing = await find(key);
  if (existing) return { key, stored: existing, created: false };

  const pdf = await (pool?.renderLayout ?? renderLayout)(layout, {
    ...render,
    config: { ...config, metadata: { ...config?.metadata, title } },
  });
  return { key, stored: await save(key, pdf), created: true };
}

/** The part of a Fastify instance `acceptLayouts` uses. Loose, so every Fastify version's types fit. */
type FastifyLike = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addContentTypeParser(...args: any[]): unknown;
};

/**
 * Lets a Fastify (or NestJS on Fastify) server receive measured pages, up to `maxBytes` (30 MB;
 * `Infinity` for any size):
 * `request.body` is then the bytes. Fastify refuses this content type, and bodies over 1 MB, until told
 * otherwise; the larger limit applies to this content type only.
 */
export function acceptLayouts(fastify: FastifyLike, maxBytes = DEFAULT_MAX_BODY_BYTES): void {
  // Fastify wants a whole number, so no limit is the largest one.
  const bodyLimit = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(limitOf("maxBytes", maxBytes, DEFAULT_MAX_BODY_BYTES)));
  fastify.addContentTypeParser(
    LAYOUT_CONTENT_TYPE,
    { parseAs: "buffer", bodyLimit },
    (_request: unknown, body: Uint8Array, done: (error: null, body: Uint8Array) => void) =>
      done(null, body),
  );
}
