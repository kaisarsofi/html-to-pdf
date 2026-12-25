/**
 * @kaisarsofi/html-to-pdf/react-lazy
 *
 * The same `usePdf` and `PdfButton` as `/react`, but the library (about 230 KB gzipped) is loaded the
 * first time a PDF is made instead of with the page:
 *
 *   import { usePdf } from '@kaisarsofi/html-to-pdf/react-lazy';
 */

import { createBindings } from "./react-bindings.js";

export type { PdfButtonProps, PdfStatus, UsePdf } from "./react-bindings.js";
export { PdfRequestError, type SendLayout, type ServerPdf } from "./request-pdf.js";

export const { usePdf, PdfButton } = createBindings(() => import("./index.js"));
