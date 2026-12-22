/**
 * Page contents are compressed when the PDF is saved. pdf-lib does it in JavaScript (pako), which
 * on a long document is a third of the time. Where the runtime has a native deflate (Node's zlib),
 * it is used instead: same bytes format, several times faster.
 */

import type { PDFDocument } from "pdf-lib";

type Deflate = (bytes: Uint8Array) => Uint8Array;
let native: Deflate | null | undefined;

/** Node's zlib, when running in Node (or Bun / Deno with Node compatibility). */
export async function nativeDeflate(): Promise<Deflate | null> {
  if (native !== undefined) return native;
  native = null;
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (proc?.versions?.node) {
    try {
      const spec = "node:zlib";
      const zlib = (await import(/* @vite-ignore */ /* webpackIgnore: true */ spec)) as {
        deflateSync: (b: Uint8Array, o?: { level?: number }) => Uint8Array;
      };
      native = (b) => zlib.deflateSync(b, { level: 6 });
    } catch {
      native = null;
    }
  }
  return native;
}

/** Makes every not-yet-compressed content stream of the document compress with `deflate`. */
export function useDeflate(pdfDoc: PDFDocument, deflate: Deflate): void {
  for (const [, obj] of pdfDoc.context.enumerateIndirectObjects()) {
    const s = obj as unknown as {
      encode?: boolean;
      contentsCache?: unknown;
      getUnencodedContents?: () => Uint8Array;
    };
    if (!s.encode || !s.contentsCache || typeof s.getUnencodedContents !== "function") continue;
    let value: Uint8Array | undefined;
    s.contentsCache = {
      access: () => (value ??= deflate(s.getUnencodedContents!())),
      invalidate: () => {
        value = undefined;
      },
    };
  }
}
