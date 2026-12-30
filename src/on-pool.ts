/** Decides where a PDF is written: on the caller's pool, on the process's own, or right here. */

import type { PdfResult } from "./config.js";
import type { PdfPoolError } from "./core/pool-error.js";
import type { PdfPool } from "./node-pool.js";

export type PoolOption = {
  /**
   * Where the PDF is written. By default, on Node, on worker threads that the package starts and
   * shares, so that a long PDF does not hold up other requests. `false`: on the calling thread. Or a
   * pool of your own, from `createPdfPool()` (`/node-pool`), to set its threads and limits.
   */
  pool?: PdfPool | false;
};

export async function onPool(
  options: PoolOption & { fontkit?: unknown },
  onThread: (pool: PdfPool) => Promise<PdfResult>,
  here: () => Promise<PdfResult>,
): Promise<PdfResult> {
  if (options.pool === false) return here();
  if (options.pool) return onThread(options.pool);
  if (options.fontkit) return here(); // it cannot be sent to a thread

  const shared = await import("#shared-pool").catch(() => null);
  const pool = shared?.sharedPool();
  if (!pool) return here();
  try {
    return await onThread(pool);
  } catch (error) {
    // Nothing has been written, or asked of an `images` function, when it fails in these two ways.
    const { name, code } = error as PdfPoolError;
    if (name !== "PdfPoolError" || (code !== "unavailable" && code !== "unsendable")) throw error;
    if (code === "unavailable") shared!.sharedPoolFailed(error);
    return here();
  }
}
