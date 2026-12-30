/**
 * @kaisarsofi/html-to-pdf/node-pool
 *
 * Writes PDFs on worker threads, so that a long one does not hold up a Node server's other requests:
 *
 *   import { createPdfPool } from '@kaisarsofi/html-to-pdf/node-pool';
 *
 *   const pool = createPdfPool();                                  // once, when the server starts
 *   const { bytes } = await pool.htmlToPdf(html, { data });        // as /lite
 *   app.post('/api/pdf', nodePdfHandler({ authorize, pool }));     // as /server
 *
 * Node only. The PDFs are the same as without it.
 */

import os from "node:os";
import { Worker } from "node:worker_threads";
import type { PdfResult } from "./config.js";
import { LayoutError, limitOf } from "./core/limits.js";
import { PdfPoolError } from "./core/pool-error.js";
import type { PdfLayout } from "./core/wire.js";
import type { LiteOptions } from "./lite.js";
import { fillTemplate } from "./lite/template.js";
import type { RenderLayoutOptions } from "./render-layout.js";

export type PdfPoolOptions = {
  /**
   * Threads, each writing one PDF at a time. They start when first needed and are then kept.
   * Default: one fewer than the processor's cores, from 1 to 4.
   */
  threads?: number;
  /** PDFs that may wait for a thread; past that, `PdfPoolError` with code "busy". Default 64. */
  maxQueue?: number;
  /**
   * How long one PDF may take, in ms, not counting its wait. Past that its thread is stopped and
   * replaced. Default 60,000. `Infinity` for no limit.
   */
  timeoutMs?: number;
  /**
   * JavaScript heap each thread may use, in MB. A thread that needs more is stopped, and its PDF
   * fails. File bytes (fonts, images) are not counted. Default: Node's own limit.
   */
  maxMemoryMb?: number;
};

export type PdfPool = {
  /**
   * `htmlToPdf()` of /lite, on a thread. `images` must be a map of bytes: a function cannot be sent
   * to a thread, and neither can `fontkit`.
   */
  htmlToPdf(html: string, options?: LiteOptions): Promise<PdfResult>;
  /** `renderLayout()` of /server, on a thread. `fontkit` cannot be sent to one. */
  renderLayout(
    layout: PdfLayout | string | Uint8Array | ArrayBuffer,
    options?: RenderLayoutOptions,
  ): Promise<PdfResult>;
  /** Takes no more PDFs, finishes those already accepted, and stops the threads. */
  close(): Promise<void>;
};

/** @internal What is sent to a thread. */
export type PoolJob =
  | { kind: "html"; input: string; options: LiteOptions }
  | { kind: "layout"; input: PdfLayout | string | Uint8Array; options: RenderLayoutOptions };

/** @internal What a thread answers. */
export type PoolReply =
  | { pdf: PdfResult }
  | { error: { name: string; message: string; stack?: string | undefined } };

type Task = { job: PoolJob; resolve(pdf: PdfResult): void; reject(error: unknown): void };
type Thread = { worker: Worker; task: Task | null; timer?: ReturnType<typeof setTimeout>; stopping: boolean };

/** The longest a timer can wait; past it Node fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

function defaultThreads(): number {
  const cores = os.availableParallelism?.() ?? os.cpus().length;
  return Math.min(4, Math.max(1, cores - 1));
}

/** The error a thread met, of the class it had there, so that `instanceof LayoutError` works. */
function revive({ name, message, stack }: { name: string; message: string; stack?: string | undefined }): Error {
  const error =
    name === "LayoutError" ? new LayoutError("")
    : name === "RangeError" ? new RangeError()
    : name === "TypeError" ? new TypeError()
    : new Error();
  error.name = name;
  error.message = message;
  if (stack) error.stack = stack;
  return error;
}

function crash(cause: unknown): PdfPoolError {
  const code = (cause as { code?: unknown } | null | undefined)?.code;
  const why =
    code === "ERR_WORKER_OUT_OF_MEMORY" ? "the PDF needed more memory than its thread may use (maxMemoryMb)"
    : code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND"
      ? "the thread's file was not found; keep this package out of your server bundle (in Next.js, serverExternalPackages)"
    : "the thread writing the PDF stopped";
  return new PdfPoolError("crashed", why, { cause });
}

/** Starts a pool of threads that write PDFs. Make one when the server starts, and share it. */
export function createPdfPool(options: PdfPoolOptions = {}): PdfPool {
  // Checked now, so that a mistake shows when the server starts.
  const size = options.threads ?? defaultThreads();
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError(`html-to-pdf: threads must be a whole number of 1 or more (got ${String(size)})`);
  }
  const maxQueue = limitOf("maxQueue", options.maxQueue, 64);
  const timeoutMs = limitOf("timeoutMs", options.timeoutMs, 60_000);
  const { maxMemoryMb } = options;
  if (maxMemoryMb !== undefined && !(Number.isFinite(maxMemoryMb) && maxMemoryMb > 0)) {
    throw new RangeError(`html-to-pdf: maxMemoryMb must be a number above 0 (got ${String(maxMemoryMb)})`);
  }

  const threads = new Set<Thread>();
  const queue: Task[] = [];
  let closing: Promise<void> | null = null;
  let closed = () => {};

  /** Ends the thread's task, once, and returns it. */
  const take = (thread: Thread): Task | null => {
    const { task } = thread;
    clearTimeout(thread.timer);
    thread.task = null;
    return task;
  };

  const stop = (thread: Thread) => {
    thread.stopping = true;
    thread.worker.ref(); // so that the process waits for it, and `close()` settles
    void thread.worker.terminate();
  };

  const start = (): Thread => {
    const worker = new Worker(new URL("./pool-worker.js", import.meta.url), {
      name: "html-to-pdf",
      execArgv: [], // the process's own flags (loaders, --input-type) are not for this file
      ...(maxMemoryMb !== undefined ? { resourceLimits: { maxOldGenerationSizeMb: maxMemoryMb } } : {}),
    });
    const thread: Thread = { worker, task: null, stopping: false };
    worker.on("message", (reply: PoolReply) => {
      const task = take(thread);
      if ("pdf" in reply) task?.resolve(reply.pdf);
      else task?.reject(revive(reply.error));
      if (!thread.stopping) worker.unref(); // an idle pool does not keep the process running
      pump();
    });
    worker.on("error", (error) => {
      thread.stopping = true; // "exit" follows
      take(thread)?.reject(crash(error));
    });
    worker.on("exit", () => {
      take(thread)?.reject(crash(undefined));
      threads.delete(thread);
      pump();
    });
    threads.add(thread);
    return thread;
  };

  const give = (thread: Thread, task: Task) => {
    const { input } = task.job;
    try {
      // The bytes are our own copy (see `renderLayout`), so they can be moved.
      thread.worker.postMessage(task.job, input instanceof Uint8Array ? [input.buffer] : []);
    } catch (error) {
      thread.worker.unref(); // it may have been started for this
      task.reject(new TypeError("html-to-pdf: the options hold something that cannot be sent to a thread, such as a function", { cause: error }));
      return;
    }
    thread.task = task;
    thread.worker.ref();
    if (timeoutMs <= MAX_TIMER_MS) {
      thread.timer = setTimeout(() => {
        take(thread)?.reject(new PdfPoolError("timeout", `the PDF took longer than ${timeoutMs} ms (timeoutMs)`));
        stop(thread);
      }, timeoutMs);
    }
  };

  const idle = () => [...threads].find((t) => !t.task && !t.stopping);

  /** Hands waiting tasks to free threads, starting threads while there are fewer than `size`. */
  const pump = () => {
    while (queue.length) {
      let thread = idle();
      if (!thread) {
        if (threads.size >= size) return;
        try {
          thread = start();
        } catch (error) {
          queue.shift()!.reject(crash(error));
          continue;
        }
      }
      give(thread, queue.shift()!);
    }
    if (!closing) return;
    for (const thread of threads) if (!thread.task && !thread.stopping) stop(thread);
    if (!threads.size) closed();
  };

  const accept = () => {
    if (closing) throw new PdfPoolError("closed", "the pool is closed");
    if (!idle() && threads.size >= size && queue.length >= maxQueue) {
      throw new PdfPoolError("busy", `every thread is busy and ${queue.length} PDFs are waiting (maxQueue)`);
    }
  };

  const add = (job: PoolJob) =>
    new Promise<PdfResult>((resolve, reject) => {
      queue.push({ job, resolve, reject });
      pump();
    });

  const refuseFontkit = (given: { fontkit?: unknown }) => {
    if (given.fontkit) throw new TypeError("html-to-pdf: `fontkit` cannot be sent to a thread; leave it out, it is loaded there");
  };

  return {
    async htmlToPdf(html, given = {}) {
      accept();
      refuseFontkit(given);
      if (typeof given.images === "function") {
        throw new TypeError("html-to-pdf: `images` cannot be a function in a pool; load the images first and pass a map: { 'logo.png': bytes }");
      }
      // Filled here: a value with methods (a decimal, a database record) would lose them on the way.
      const { data, ...rest } = given;
      const input = data === undefined || typeof html !== "string" ? html : fillTemplate(html, data);
      return add({ kind: "html", input, options: rest });
    },
    async renderLayout(layout, given = {}) {
      accept();
      refuseFontkit(given);
      const isBytes = layout instanceof Uint8Array || layout instanceof ArrayBuffer;
      // A copy: the caller keeps theirs, and a Node Buffer shares its memory with others.
      return add({ kind: "layout", input: isBytes ? new Uint8Array(layout) : layout, options: given });
    },
    close() {
      if (!closing) {
        closing = new Promise((resolve) => (closed = resolve));
        pump();
      }
      return closing;
    },
  };
}

export { PdfPoolError, type PdfPoolErrorCode } from "./core/pool-error.js";
export { LayoutError } from "./core/limits.js";
export type { PdfResult } from "./config.js";
export type { LiteOptions } from "./lite.js";
export type { RenderLayoutOptions } from "./render-layout.js";
