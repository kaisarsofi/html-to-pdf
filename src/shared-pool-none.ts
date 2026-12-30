/** `#shared-pool` where there are no worker threads (browsers, edge runtimes): see package.json `imports`. */

import type { PdfPool } from "./node-pool.js";

export function sharedPool(): PdfPool | null {
  return null;
}

export function sharedPoolFailed(_error: unknown): void {}
