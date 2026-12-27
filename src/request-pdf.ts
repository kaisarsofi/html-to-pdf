/**
 * Asking your server for a PDF of an element: measure it, send it, get the server's answer. Nothing
 * here imports the library itself, so a page can load it before it is needed (see react-lazy.ts).
 */

import type { PdfConfig } from "./config.js";
import type { PdfLayout } from "./core/wire.js";
import { LAYOUT_CONTENT_TYPE, LAYOUT_FILE_NAME } from "./core/upload.js";

/**
 * Where the measured page goes: a URL to POST it to, or your own function when the request needs
 * headers, a token or an HTTP client.
 */
export type SendLayout<T> = string | ((layout: File) => Promise<T>);

/** What `requestPdf` resolves to when it is given a URL: the server's JSON, or `{ url }`. */
export type ServerPdf = { url: string };

/** The server answered with an error status. */
export class PdfRequestError extends Error {
  constructor(
    readonly status: number,
    /** The answer itself, to read a message from. */
    readonly response: Response,
  ) {
    super(`html-to-pdf: the server answered ${status}.`);
    this.name = "PdfRequestError";
  }
}

type Measure = {
  extractLayout(source: Element | string, config?: PdfConfig): Promise<PdfLayout>;
  packLayout(layout: PdfLayout): Promise<Uint8Array>;
};

export async function measureToFile(
  lib: Measure,
  source: Element | string,
  config?: PdfConfig,
): Promise<File> {
  const packed = await lib.packLayout(await lib.extractLayout(source, config));
  return new File([packed as BlobPart], LAYOUT_FILE_NAME, { type: LAYOUT_CONTENT_TYPE });
}

export async function sendLayout<T>(layout: File, to: SendLayout<T>): Promise<T> {
  if (typeof to === "function") return to(layout);
  const response = await fetch(to, {
    method: "POST",
    headers: { "content-type": LAYOUT_CONTENT_TYPE },
    body: layout,
  });
  if (!response.ok) throw new PdfRequestError(response.status, response);
  // A server that sends the PDF itself, instead of a link to it.
  if (response.headers.get("content-type")?.startsWith("application/pdf")) {
    return { url: URL.createObjectURL(await response.blob()) } as T;
  }
  return (await response.json()) as T;
}

/**
 * Opens a tab at once and points it at the link when `request` has it: browsers block a tab opened
 * after a wait. Call it straight from a click. The tab closes if the request fails.
 */
export async function openWhenReady<T extends ServerPdf>(request: () => Promise<T>): Promise<T> {
  const tab = window.open("", "_blank");
  try {
    const pdf = await request();
    const { protocol } = new URL(pdf.url, location.href);
    if (!["http:", "https:", "blob:"].includes(protocol)) {
      throw new Error(`html-to-pdf: the server's link is not a web address (${protocol}).`);
    }
    if (tab) {
      tab.opener = null;
      tab.location.href = new URL(pdf.url, location.href).href;
    }
    return pdf;
  } catch (error) {
    tab?.close();
    throw error;
  }
}
