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

import {
  createElement,
  useCallback,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import type { PdfConfig, PdfResult } from "./config.js";
import { downloadPdf, generatePdf } from "./index.js";

export type PdfStatus = "idle" | "working" | "done" | "error";

export type UsePdf<T extends Element> = {
  /** Attach to the element to turn into a PDF. */
  ref: RefObject<T | null>;
  /** Builds the PDF and saves it (on iPhone and iPad too: call it straight from a tap). */
  download(filename?: string, config?: PdfConfig): Promise<PdfResult | null>;
  /** Builds the PDF and returns its bytes, for uploading or previewing. */
  generate(config?: PdfConfig): Promise<PdfResult | null>;
  status: PdfStatus;
  /** True while a PDF is being built. */
  busy: boolean;
  /** The last PDF built. */
  result: PdfResult | null;
  /** Why the last attempt failed. */
  error: Error | null;
};

/**
 * Tracks one element and builds PDFs of it. `config` is the default for every call; a call's own
 * config is merged over it. Errors are caught and kept in `error` (the call resolves to null).
 */
export function usePdf<T extends Element = HTMLElement>(
  config: PdfConfig = {},
): UsePdf<T> {
  const ref = useRef<T | null>(null);
  const [status, setStatus] = useState<PdfStatus>("idle");
  const [result, setResult] = useState<PdfResult | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const configRef = useRef(config);
  configRef.current = config;

  const run = useCallback(
    async (build: (el: T, cfg: PdfConfig) => Promise<PdfResult>, cfg?: PdfConfig) => {
      const el = ref.current;
      if (!el) {
        const e = new Error("html-to-pdf: usePdf's ref is not attached to an element.");
        setError(e);
        setStatus("error");
        return null;
      }
      setStatus("working");
      setError(null);
      try {
        const out = await build(el, { ...configRef.current, ...cfg });
        setResult(out);
        setStatus("done");
        return out;
      } catch (err) {
        setError(err instanceof Error ? err : new Error(String(err)));
        setStatus("error");
        return null;
      }
    },
    [],
  );

  const download = useCallback(
    (filename = "document.pdf", cfg?: PdfConfig) =>
      run((el, c) => downloadPdf(el, filename, c), cfg),
    [run],
  );
  const generate = useCallback(
    (cfg?: PdfConfig) => run((el, c) => generatePdf(el, c), cfg),
    [run],
  );

  return { ref, download, generate, status, busy: status === "working", result, error };
}

export type PdfButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  /** The element to save: a CSS selector or a ref. */
  target: string | RefObject<Element | null>;
  /** Default 'document.pdf'. */
  filename?: string;
  config?: PdfConfig;
  /** Shown while the PDF is being built. Default: the children. */
  busyLabel?: ReactNode;
  onDone?(result: PdfResult): void;
  onError?(error: Error): void;
  children?: ReactNode;
};

/**
 * A button that saves `target` as a PDF. Marked `data-pdf-hide`, so it never appears in its own
 * PDF, and disabled while working.
 */
export function PdfButton({
  target,
  filename = "document.pdf",
  config,
  busyLabel,
  onDone,
  onError,
  children,
  disabled,
  ...rest
}: PdfButtonProps): ReactElement {
  const [busy, setBusy] = useState(false);
  const onClick = async () => {
    const el =
      typeof target === "string" ? document.querySelector(target) : target.current;
    if (!el) {
      onError?.(new Error("html-to-pdf: PdfButton's target was not found."));
      return;
    }
    setBusy(true);
    try {
      onDone?.(await downloadPdf(el, filename, config));
    } catch (err) {
      onError?.(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setBusy(false);
    }
  };
  return createElement(
    "button",
    {
      type: "button",
      "data-pdf-hide": "",
      "aria-busy": busy || undefined,
      ...rest,
      disabled: disabled || busy,
      onClick,
    },
    busy && busyLabel !== undefined ? busyLabel : children,
  );
}
