/**
 * `#shared-pool` on Node: the threads PDFs are written on when the caller names no pool. One for the
 * process, started by the first PDF.
 */

import { isMainThread } from "node:worker_threads";
import { createPdfPool, type PdfPool } from "./node-pool.js";

type Runtime = {
  process?: { versions?: Record<string, string | undefined>; env?: Record<string, string | undefined> };
  navigator?: { userAgent?: string };
};

/** Whether threads help here. Runtimes that imitate Node are left as they were. */
function wanted(): boolean {
  const { process, navigator } = globalThis as Runtime;
  const versions = process?.versions;
  if (!versions?.node || versions.bun || versions.deno || navigator?.userAgent === "Cloudflare-Workers") return false;
  // Already off the main thread: in a thread of ours, or of the app's own.
  if (!isMainThread) return false;
  // One request at a time, so there is nobody to hold up, and starting a thread would only take time.
  return !process?.env?.AWS_LAMBDA_FUNCTION_NAME;
}

let shared: PdfPool | null | undefined;
let worked = false;

/** The process's pool, or null to write on the calling thread. */
export function sharedPool(): PdfPool | null {
  if (shared === undefined) {
    // No limits of its own: code that makes a thousand PDFs at once, or one for ten minutes, may.
    const pool = wanted() ? createPdfPool({ maxQueue: Infinity, timeoutMs: Infinity }) : null;
    const noted = <T>(pdf: T): T => {
      worked = true;
      return pdf;
    };
    shared = pool && {
      htmlToPdf: (html, options) => pool.htmlToPdf(html, options).then(noted),
      renderLayout: (layout, options) => pool.renderLayout(layout, options).then(noted),
      close: () => pool.close(),
    };
  }
  return shared;
}

/** No thread could be started. If none ever was, stop trying, and say so once. */
export function sharedPoolFailed(error: unknown): void {
  if (worked || !shared) return;
  shared = null;
  console.warn(
    "[html-to-pdf] PDFs are written on the main thread, because worker threads could not be started. " +
      "Pass `pool: false` to choose this, and see docs/server.md#worker-threads.",
    error,
  );
}
