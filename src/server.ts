/**
 * @kaisarsofi/html-to-pdf/server
 *
 * Writes PDFs on a server, without a browser. The user's browser measures the document with
 * `extractLayout()` (the main entry point) and sends the result; the server writes the PDF:
 *
 *   import { renderLayout } from '@kaisarsofi/html-to-pdf/server';
 *   const { bytes } = await renderLayout(await request.text());
 *
 * Nothing here touches the DOM or the network, so it runs in Node 18+, Bun, Deno, serverless
 * functions and edge runtimes.
 */

export { renderLayout, applyFields, type RenderLayoutOptions } from "./render-layout.js";
export {
  createPdfHandler,
  nodePdfHandler,
  createPdfResponder,
  type PdfHandlerOptions,
  type PdfAnswer,
  type StoredPdf,
} from "./handler.js";
export {
  acceptLayouts,
  pdfFileName,
  pdfKey,
  storePdf,
  type StorePdfOptions,
} from "./store-pdf.js";
export { PdfPoolError, type PdfPoolErrorCode } from "./core/pool-error.js";
export { LAYOUT_CONTENT_TYPE } from "./core/upload.js";
export { VERSION } from "./version.js";
export { packLayout, unpackLayout } from "./core/pack.js";
export {
  validateLayout,
  LayoutError,
  DEFAULT_LIMITS,
  LAYOUT_FORMAT,
  LAYOUT_VERSION,
  type PdfLayout,
  type LayoutConfig,
  type LayoutLimits,
  type SerializedFont,
  type WirePrim,
  type WireBand,
  type WireTextPrim,
  browserConfig,
} from "./core/wire.js";
export { PAGE_SIZES } from "./config.js";
export type {
  MetadataConfig,
  PageConfig,
  PageMargin,
  PageSize,
  PageText,
  PdfResult,
} from "./config.js";
export type { FontSource } from "./core/font-registry.js";
