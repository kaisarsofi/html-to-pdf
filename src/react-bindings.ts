/**
 * The React bindings, over a way to get the library: `/react` has it imported already, `/react-lazy`
 * loads it on first use.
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
import { openWhenReady, type SendLayout, type ServerPdf } from "./request-pdf.js";

type Library = Pick<typeof import("./index.js"), "downloadPdf" | "generatePdf" | "requestPdf">;

export type PdfStatus = "idle" | "working" | "done" | "error";

export type UsePdf<T extends Element> = {
  /** Attach to the element to turn into a PDF. */
  ref: RefObject<T | null>;
  /** Builds the PDF and saves it (on iPhone and iPad too: call it straight from a tap). */
  download(filename?: string, config?: PdfConfig): Promise<PdfResult | null>;
  /** Builds the PDF and returns its bytes, for uploading or previewing. */
  generate(config?: PdfConfig): Promise<PdfResult | null>;
  /**
   * Has your server write the PDF and returns its answer. `to` is the URL to POST the measured page
   * to, or a function that sends it.
   */
  request<R = ServerPdf>(to: SendLayout<R>, config?: PdfConfig): Promise<R | null>;
  /** `request`, then shows the PDF in a new tab. Call it straight from a click. */
  open<R extends ServerPdf = ServerPdf>(to: SendLayout<R>, config?: PdfConfig): Promise<R | null>;
  status: PdfStatus;
  /** True while a PDF is being built. */
  busy: boolean;
  /** The last PDF built in the browser. */
  result: PdfResult | null;
  /** Why the last attempt failed. */
  error: Error | null;
};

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

export function createBindings(load: () => Library | Promise<Library>) {
  /** Without a wait when the library is there already: an iPhone only downloads straight from a tap. */
  function use<R>(work: (lib: Library) => Promise<R>): Promise<R> {
    const lib = load();
    return lib instanceof Promise ? lib.then(work) : work(lib);
  }

  /**
   * Tracks one element and builds PDFs of it. `config` is the default for every call; a call's own
   * config is merged over it. Errors are caught and kept in `error` (the call resolves to null).
   * `sharedRef` is for an element you have a ref to already, or two buttons with a state each.
   */
  function usePdf<T extends Element = HTMLElement>(
    config: PdfConfig = {},
    sharedRef?: RefObject<T | null>,
  ): UsePdf<T> {
    const ownRef = useRef<T | null>(null);
    const ref = sharedRef ?? ownRef;
    const refRef = useRef(ref);
    refRef.current = ref;
    const [status, setStatus] = useState<PdfStatus>("idle");
    const [result, setResult] = useState<PdfResult | null>(null);
    const [error, setError] = useState<Error | null>(null);
    const configRef = useRef(config);
    configRef.current = config;

    const run = useCallback(
      async <R,>(build: (el: T, cfg: PdfConfig) => Promise<R>, cfg?: PdfConfig): Promise<R | null> => {
        const el = refRef.current.current;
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

    const keep = useCallback((out: PdfResult) => {
      setResult(out);
      return out;
    }, []);

    const download = useCallback(
      (filename = "document.pdf", cfg?: PdfConfig) =>
        run(async (el, c) => keep(await use((lib) => lib.downloadPdf(el, filename, c))), cfg),
      [run, keep],
    );
    const generate = useCallback(
      (cfg?: PdfConfig) =>
        run(async (el, c) => keep(await use((lib) => lib.generatePdf(el, c))), cfg),
      [run, keep],
    );
    const request = useCallback(
      <R = ServerPdf,>(to: SendLayout<R>, cfg?: PdfConfig) =>
        run((el, c) => use((lib) => lib.requestPdf<R>(el, to, c)), cfg),
      [run],
    );
    const open = useCallback(
      <R extends ServerPdf = ServerPdf,>(to: SendLayout<R>, cfg?: PdfConfig) =>
        run((el, c) => openWhenReady(() => use((lib) => lib.requestPdf<R>(el, to, c))), cfg),
      [run],
    );

    return { ref, download, generate, request, open, status, busy: status === "working", result, error };
  }

  /**
   * A button that saves `target` as a PDF. Marked `data-pdf-hide`, so it never appears in its own
   * PDF, and disabled while working.
   */
  function PdfButton({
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
        // Not `onDone?.(await …)`: an optional call skips its arguments, so nothing would be built.
        const result = await use((lib) => lib.downloadPdf(el, filename, config));
        onDone?.(result);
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

  return { usePdf, PdfButton };
}
