/**
 * html-to-pdf
 *
 *   import { downloadPdf } from 'html-to-pdf';
 *   await downloadPdf(element, 'quote.pdf');
 *
 * That is the whole setup. The element is laid out in a hidden desktop-width frame in the
 * light theme, measured, and drawn as a real vector PDF (selectable text, clickable links,
 * backgrounds, gradients, rounded corners, images) across A4 pages, broken where no line,
 * row or card is crossing. Everything is configurable through an optional config object;
 * `page.mode: 'continuous'` gives one tall page instead.
 */

import { analyze } from "./core/content-flow-analyzer.js";
import { paginate } from "./core/pagination-engine.js";
import { renderLayoutPdf } from "./core/render.js";
import {
  extractLayout,
  fontsFor,
  hasStaticFace,
  measure,
  resolveSource,
  unembeddableFontWarning,
  withCssPage,
} from "./extract.js";
import { packLayout } from "./core/pack.js";
import { writePdf } from "./core/pdf-writer.js";
import {
  measureToFile,
  openWhenReady,
  sendLayout,
  type SendLayout,
  type ServerPdf,
} from "./request-pdf.js";
import { resolveAfterDownload } from "./download/after-download.js";
import { isIosBrowser } from "./download/platform.js";
import { openPreview } from "./download/preview.js";
import {
  saveBlob,
  showSavePrompt,
  showViewPrompt,
} from "./download/save-prompt.js";
import { beginStreamedDownload } from "./download/streamed-download.js";
import {
  resolveConfig,
  type PdfConfig,
  type PdfResult,
  type ResolvedConfig,
} from "./config.js";
import { loadBundledInter } from "./fonts/bundled.js";
import {
  createDesktopRender,
  type DesktopRender,
} from "./render/desktop-frame.js";

export type { AfterDownload } from "./download/after-download.js";
export type {
  DownloadConfig,
  FlowConfig,
  ImagesConfig,
  MetadataConfig,
  PageConfig,
  PageMargin,
  PageSize,
  PageText,
  PdfConfig,
  PdfResult,
  RenderConfig,
} from "./config.js";
export type {
  PdfLayout,
  LayoutConfig,
  LayoutLimits,
  SerializedFont,
  WirePrim,
  WireBand,
  WireTextPrim,
} from "./core/wire.js";
export {
  validateLayout,
  LayoutError,
  DEFAULT_LIMITS,
  LAYOUT_FORMAT,
  LAYOUT_VERSION,
} from "./core/wire.js";
export {
  renderLayout,
  type RenderLayoutOptions,
} from "./render-layout.js";
export { extractLayout } from "./extract.js";
export { packLayout } from "./core/pack.js";
export { LAYOUT_CONTENT_TYPE } from "./core/upload.js";
export { VERSION } from "./version.js";
export {
  PdfRequestError,
  type SendLayout,
  type ServerPdf,
} from "./request-pdf.js";
export {
  previewPageBreaks,
  type PageBreakPreview,
} from "./preview.js";
export type { FontSource } from "./core/font-registry.js";
export type { ImageLoader } from "./core/image-embed.js";
export { PAGE_SIZES } from "./config.js";
export { prepareDownloads } from "./download/streamed-download.js";
export { discoverWebFonts, classifyFamily } from "./core/font-registry.js";

/**
 * The page's fonts plus, when the text uses Inter and no embeddable Inter was supplied, the bundled
 * Inter. `inter` reports whether the bundle was added (so the "cannot be embedded" warning is dropped).
 */
async function withBundledInter(
  cfg: ResolvedConfig,
  doc: Document,
  used: Set<string>,
) {
  const fonts = fontsFor(cfg, doc);
  const fallbackFonts = cfg.fallbackFonts;
  if (
    !cfg.bundledInter ||
    !used.has("inter") ||
    hasStaticFace(fonts, "inter")
  ) {
    return { fonts, fallbackFonts, inter: false };
  }
  try {
    const bundle = await loadBundledInter();
    return {
      fonts: [...fonts, ...bundle.fonts],
      fallbackFonts: [...fallbackFonts, ...bundle.fallbackFonts],
      inter: true,
    };
  } catch {
    return { fonts, fallbackFonts, inter: false };
  }
}

/** 'preserve': every element where the browser put it, drawn with its backgrounds, borders and images. */
async function generatePreserved(
  root: Element,
  cfg: ResolvedConfig,
  doc: Document,
): Promise<PdfResult> {
  const m = await measure(root, cfg, doc);
  const setup = await withBundledInter(cfg, doc, m.used);
  return renderLayoutPdf(m.layout, cfg, {
    fonts: setup.fonts,
    fallbackFonts: setup.fallbackFonts,
    ...(m.title ? { title: m.title } : {}),
    ...(m.language ? { language: m.language } : {}),
    ...(cfg.images.loader ? { imageLoader: cfg.images.loader } : {}),
    warnings: unembeddableFontWarning(cfg, doc, m.used, setup.inter),
  });
}

/** 'flow': re-stacks text, images and table rows into pages. */
async function generateFlow(
  root: Element,
  cfg: ResolvedConfig,
  doc: Document,
): Promise<PdfResult> {
  const { size, margin } = cfg.page;
  const boxes = analyze(root);
  const { pages, warnings } = paginate(boxes, {
    pageHeight: size.height,
    marginTop: margin.top,
    marginBottom: margin.bottom,
    oversized: cfg.flow.oversized,
    minFill: cfg.flow.minFill,
  });
  const written = await writePdf(pages, {
    pageWidthPt: size.width,
    pageHeightPt: size.height,
    marginLeftPt: margin.left,
    marginTopPt: margin.top,
    fonts: fontsFor(cfg, doc),
    fallbackFonts: cfg.fallbackFonts,
    bundledFallback: cfg.bundledFallbackFont,
    fontkit: cfg.fontkit,
    ...(cfg.images.loader ? { imageLoader: cfg.images.loader } : {}),
    imageResolution: cfg.images.resolution,
  });
  return {
    bytes: written.bytes,
    pageCount: pages.length,
    warnings: [...warnings, ...written.warnings],
    notes: [],
  };
}

/**
 * Generates a PDF from an element (or a CSS selector) and returns its bytes.
 * Never throws for a missing font, glyph or image; those become `warnings`.
 */
export async function generatePdf(
  source: Element | string,
  config: PdfConfig = {},
): Promise<PdfResult> {
  const element = resolveSource(source);
  const doc = element.ownerDocument;
  const cfg = resolveConfig(withCssPage(config, doc));

  let render: DesktopRender | null = null;
  try {
    let root: Element = element;
    if (cfg.render) {
      render = await createDesktopRender(element, cfg.render);
      root = render.root;
    }
    const result =
      cfg.layout === "flow"
        ? await generateFlow(root, cfg, doc)
        : await generatePreserved(root, cfg, doc);
    if (cfg.logWarnings && result.warnings.length)
      console.warn("[html-to-pdf]", ...result.warnings);
    return result;
  } finally {
    render?.dispose();
  }
}

/**
 * Generates a PDF and saves it in the browser.
 *
 * On iPhone and iPad, Safari only saves a file when the download starts from a tap, and the PDF
 * takes longer to build than a tap stays valid, so a plain link click afterwards would open a
 * preview instead. There the download is started at the tap and the PDF is streamed into it
 * when ready, then `download.after` decides what follows: a small "View PDF" box (default), going
 * straight to the PDF, or nothing. If that
 * cannot run (no service worker support, a strict CSP, a private tab), a small "Save PDF" box asks
 * for one more tap. Every other browser saves directly.
 */
export async function downloadPdf(
  source: Element | string,
  filename = "document.pdf",
  config: PdfConfig = {},
): Promise<PdfResult> {
  const fileName = filename.endsWith(".pdf") ? filename : `${filename}.pdf`;
  const isIos = isIosBrowser();
  const streamed = isIos ? await beginStreamedDownload(fileName) : null;

  let result: PdfResult;
  try {
    result = await generatePdf(source, config);
  } catch (error) {
    streamed?.fail();
    throw error;
  }

  const blob = new Blob([result.bytes as BlobPart], {
    type: "application/pdf",
  });

  if (streamed) {
    streamed.finish(result.bytes);

    const after = resolveAfterDownload(config.download?.after);
    if (after === "dialog") showViewPrompt(blob, fileName);
    else if (after === "preview") openPreview(blob);

    return result;
  }

  if (isIos) showSavePrompt(blob, fileName);
  else saveBlob(blob, fileName);

  return result;
}

/**
 * Measures an element and returns it as a small file, ready to be the body of a request to your
 * server, which writes the PDF from it with `renderLayout()` or `storePdf()`.
 */
export function layoutFile(
  source: Element | string,
  config: PdfConfig = {},
): Promise<File> {
  return measureToFile({ extractLayout, packLayout }, source, config);
}

/**
 * Has your server write the PDF, and returns its answer:
 *
 *   const { url } = await requestPdf('#invoice', '/api/invoices/42/pdf');
 *
 * `to` is the URL to POST the measured page to, or a function that sends it your own way. A server
 * that answers with the PDF itself instead of JSON gives a `blob:` link to it as `url`.
 */
export async function requestPdf<T = ServerPdf>(
  source: Element | string,
  to: SendLayout<T>,
  config: PdfConfig = {},
): Promise<T> {
  return sendLayout(await layoutFile(source, config), to);
}

/**
 * `requestPdf`, then shows the PDF in a new tab. Call it straight from a click, or the browser blocks
 * the tab. The link is returned as well, to offer when a tab could not be opened.
 */
export function openPdf<T extends ServerPdf = ServerPdf>(
  source: Element | string,
  to: SendLayout<T>,
  config: PdfConfig = {},
): Promise<T> {
  return openWhenReady(() => requestPdf(source, to, config));
}
