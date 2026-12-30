/** Apart from the pool itself, so that /server can recognise these without importing anything of Node's. */

/**
 * - `busy`: every thread is working and the queue is full. Answer 503.
 * - `closed`: the pool was closed. Answer 503.
 * - `timeout`: the PDF took longer than `timeoutMs`; its thread was stopped.
 * - `unavailable`: no thread could be started: the runtime has none, or the thread's file was not found.
 * - `unsendable`: the options hold something that cannot be sent to a thread, such as a function.
 * - `crashed`: the thread died, out of memory for example. Other PDFs are not affected.
 */
export type PdfPoolErrorCode = "busy" | "closed" | "timeout" | "crashed" | "unavailable" | "unsendable";

export class PdfPoolError extends Error {
  constructor(readonly code: PdfPoolErrorCode, message: string, options?: { cause?: unknown }) {
    super(`html-to-pdf: ${message}`, options);
    this.name = "PdfPoolError";
  }
}
