/** Apart from the pool itself, so that /server can recognise these without importing anything of Node's. */

/**
 * - `busy`: every thread is working and the queue is full. Answer 503.
 * - `closed`: the pool was closed. Answer 503.
 * - `timeout`: the PDF took longer than `timeoutMs`; its thread was stopped.
 * - `crashed`: the thread died, out of memory for example. Other PDFs are not affected.
 */
export type PdfPoolErrorCode = "busy" | "closed" | "timeout" | "crashed";

export class PdfPoolError extends Error {
  constructor(readonly code: PdfPoolErrorCode, message: string, options?: { cause?: unknown }) {
    super(`html-to-pdf: ${message}`, options);
    this.name = "PdfPoolError";
  }
}
