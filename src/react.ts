/**
 * @kaisarsofi/html-to-pdf/react
 *
 *   const pdf = usePdf<HTMLDivElement>();
 *   <div ref={pdf.ref}>…</div>
 *   <button onClick={() => pdf.download('report.pdf')} disabled={pdf.busy}>Download</button>
 *
 * or, for the common case, one component:
 *
 *   <PdfButton target="#invoice" filename="invoice.pdf">Download PDF</PdfButton>
 *
 * Client-side only (in Next.js, use it in a 'use client' component). React 17+ is a peer dependency.
 */

import { downloadPdf, generatePdf, requestPdf } from "./index.js";
import { createBindings } from "./react-bindings.js";

export type { PdfButtonProps, PdfStatus, UsePdf } from "./react-bindings.js";
export { PdfRequestError, type SendLayout, type ServerPdf } from "./request-pdf.js";

const library = { downloadPdf, generatePdf, requestPdf };

export const { usePdf, PdfButton } = createBindings(() => library);
