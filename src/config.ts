/**
 * config.ts
 *
 * Everything a user can change, and what it defaults to. Every field is
 * optional: `downloadPdf(element)` with no config produces the exact desktop
 * layout of the element across A4 pages.
 */

import { limitOf } from "./core/limits.js";
import type { EncryptOptions } from "./core/encrypt.js";
import type { FontSource } from "./core/font-registry.js";
import type { ImageLoader } from "./core/image-embed.js";
import { IMAGE_DEFAULTS } from "./core/image-embed.js";

export const PAGE_SIZES = {
  A4: { width: 595.28, height: 841.89 },
  LETTER: { width: 612, height: 792 },
} as const;

export type PageSize =
  | keyof typeof PAGE_SIZES
  | { width: number; height: number };

export type PageMargin =
  | number
  | { top?: number; bottom?: number; left?: number };

export type PageConfig = {
  /** Page size in PDF points, or a name. Default 'A4'. Only matters when `mode` is 'paginated'. */
  size?: PageSize;
  /**
   * 'paginated' (default): regular pages of `size`, cut between lines of text, images and small
   * cards, so a page never ends mid-row and never closes early. 'continuous': one tall page exactly
   * as long as the document, for something that will only ever be read on a screen.
   */
  mode?: "continuous" | "paginated";
  /**
   * 'continuous' only: split a document taller than this many points into several equally wide, tall pages,
   * cut between lines of text, images and small cards. Some viewers draw a very long single page in one go
   * and scroll jerkily; several pages are drawn lazily. Default: no limit (always one page).
   */
  maxHeight?: number;
  /** Page margin in points. Default 36 for 'paginated', 0 for 'continuous'. */
  margin?: PageMargin;
  /** Colour behind each page. Default none (white). */
  background?: { r: number; g: number; b: number } | null;
  /**
   * A line of text in the top margin of every page. A string is centred; an object places text
   * left, centre and/or right. Tokens: `{page}`, `{pages}`, `{title}`, `{date}`. Default none.
   */
  header?: PageText;
  /** Like `header`, in the bottom margin. `'Page {page} of {pages}'` numbers the pages. Default none. */
  footer?: PageText;
  /**
   * Text across the middle of every page, under nothing and over everything ('DRAFT', 'PAID',
   * 'Confidential'). Same `{page}` / `{pages}` / `{title}` / `{date}` tokens as headers. Default none.
   */
  watermark?: Watermark;
  /**
   * Repeat a table's `<thead>` at the top of every page the table continues on, as a printed
   * table does. Default true.
   */
  repeatTableHeaders?: boolean;
  /** Never end a page right after a heading: keep it with the first line that follows. Default true. */
  keepHeadingsWithNext?: boolean;
  /**
   * Take `size` and `margin`, when not given here, from the page's CSS `@page` rule (the one a print
   * stylesheet sets up for `window.print()`). Default true.
   */
  cssPageRule?: boolean;
  /** Fewest lines of a paragraph left at the foot of a page (CSS `orphans`). Default 2; 1 turns it off. */
  orphans?: number;
  /** Fewest lines of a paragraph carried to the top of the next page (CSS `widows`). Default 2; 1 turns it off. */
  widows?: number;
};

export type Watermark =
  | string
  | {
      text: string;
      /** In points. Default 72. */
      fontSize?: number;
      /** Default a light grey. */
      color?: { r: number; g: number; b: number };
      /** 0..1. Default 0.15. */
      opacity?: number;
      /** Degrees, counter-clockwise. Default 45. */
      angle?: number;
      /** Default 'Helvetica, sans-serif'. */
      fontFamily?: string;
    };

export type ResolvedWatermark = {
  text: string;
  fontSize: number;
  color: { r: number; g: number; b: number };
  opacity: number;
  angle: number;
  fontFamily: string;
};

function resolveWatermark(w: Watermark | undefined | null): ResolvedWatermark | null {
  if (!w) return null;
  const o = typeof w === "string" ? { text: w } : w;
  if (!o.text) return null;
  return {
    text: o.text,
    fontSize: o.fontSize && o.fontSize > 0 ? o.fontSize : 72,
    color: o.color ?? { r: 0.5, g: 0.5, b: 0.5 },
    opacity: o.opacity === undefined ? 0.15 : Math.min(1, Math.max(0, o.opacity)),
    angle: o.angle ?? 45,
    fontFamily: o.fontFamily || "Helvetica, sans-serif",
  };
}

/** Text for a page header or footer. */
export type PageText =
  | string
  | {
      left?: string;
      center?: string;
      right?: string;
      /** In points. Default 9. */
      fontSize?: number;
      /** Default a mid grey. */
      color?: { r: number; g: number; b: number };
      /** A CSS font family: one of the document's own fonts, or a generic one. Default 'Helvetica, sans-serif'. */
      fontFamily?: string;
    };

/** The PDF's document properties, shown by viewers and used by search and screen readers. */
export type MetadataConfig = {
  /** Default: the page's `<title>`. */
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string[];
  /** Default '@kaisarsofi/html-to-pdf'. */
  creator?: string;
  /** A BCP 47 tag such as 'en-GB'. Default: the page's `<html lang>`. */
  language?: string;
};

export type RenderConfig = {
  /**
   * Which layout the PDF copies. 'desktop' (default) always uses the desktop layout. 'responsive'
   * follows the device that downloads: a phone gets the page's mobile layout at `phoneWidth`
   * (readable without zooming), anything wider gets the desktop layout.
   */
  view?: "desktop" | "responsive";
  /** 'responsive' only: screens at or below this width (CSS px) count as a phone. Default 767. */
  phoneBreakpoint?: number;
  /** 'responsive' only: width of the mobile layout in CSS px. Default 430. */
  phoneWidth?: number;
  /** Width of the viewport the copy is laid out in, so desktop breakpoints apply. Default 1440. */
  viewportWidth?: number;
  /**
   * Width of the document in CSS px. 'auto' (default) measures the element on the page and keeps the
   * result between `minContentWidth` and `maxContentWidth`, so a phone still gets a desktop-width document.
   */
  contentWidth?: number | "auto";
  /** Lower bound for 'auto'. Default 900. */
  minContentWidth?: number;
  /** Upper bound for 'auto'. Default 1200. */
  maxContentWidth?: number;
  /** 'light' (default) forces the light theme; 'dark' forces dark; 'auto' keeps the page's current theme. */
  theme?: "light" | "dark" | "auto";
  /**
   * Which of the page's CSS applies. 'screen' (default): the PDF looks like the page on screen.
   * 'print': its print stylesheet applies instead (`@media print` rules), as when the browser
   * prints, so a page already styled for printing comes out the same.
   */
  media?: "screen" | "print";
  /** Elements matching this selector are removed from the PDF. Default '[data-pdf-hide]'. */
  hide?: string;
  /** Elements matching this selector (and their contents) are skipped. Default '[data-pdf-skip]'. */
  skip?: string;
  /**
   * A box that scrolls vertically on screen (overflow: auto or scroll, with more content than fits)
   * is unrolled so all of its content prints. Default true. False prints only what is visible.
   */
  expandScrollAreas?: boolean;
};

export type ImagesConfig = {
  /** Keep this many pixels per drawn CSS pixel. 2 (default) stays sharp on retina screens and when zoomed. */
  pixelRatio?: number;
  /** JPEG quality, 0-1, for photos that are reduced. Default 0.95. */
  quality?: number;
  /** Leave an image untouched unless it is more than this many times larger than needed. Default 1.5. */
  recompressAbove?: number;
  /** Set false to embed every image exactly as fetched. Default true. */
  resample?: boolean;
  /** Called for an image the browser will not let the page read (no CORS headers). Return its bytes. */
  loader?: ImageLoader;
  /**
   * An `<svg>` is drawn as vectors up to this many shapes, and embedded as a picture past it. Default
   * 600. `Infinity` for always vectors, where the drawing allows it.
   */
  maxSvgShapes?: number;
  /**
   * Words drawn as pictures because no font may have their characters (see `rasterFallback`). Past
   * this many, they may show as "?". Default 5,000. `Infinity` for no limit.
   */
  maxWordPictures?: number;
};

export type FlowConfig = {
  /** What to do with an image taller than a whole page. Default 'scale'. */
  oversized?: "scale" | "overflow";
  /** Smallest fraction of a page a shrunk image may be reduced to. Default 0.4. */
  minFill?: number;
};

export type DownloadConfig = {
  /**
   * What happens on iPhone and iPad once `downloadPdf` has saved the file (browsers that save on their
   * own are not affected). The file is in Downloads either way.
   * - 'dialog' (default): a small "Your PDF is ready" box with a View PDF button that opens the PDF in a
   *   new tab.
   * - 'preview': go straight to the PDF in the current tab; the back button returns to your page. Tap the
   *   system "Download" prompt right away: leaving the page before it is confirmed cancels the download.
   * - 'none': do nothing.
   */
  after?: "dialog" | "preview" | "none";
};

export type PdfConfig = {
  /**
   * 'preserve' (default): an exact copy of the on-screen layout, with backgrounds, gradients, borders,
   * rounded corners, images, icons, links and text. 'flow': re-stacks the content as plain text, images
   * and tables, which suits document-like pages but loses designed layouts.
   */
  layout?: "preserve" | "flow";
  page?: PageConfig;
  /**
   * Lay the element out in a hidden desktop-width frame in the light theme, so the PDF never depends on
   * the size of the user's window. Set false to draw the element exactly as it is on screen.
   */
  render?: false | RenderConfig;
  /** Fonts to embed. 'auto' (default) uses the page's own `@font-face` rules. */
  fonts?: FontSource[] | "auto";
  /** Used, in order, for characters the page's fonts cannot draw. */
  fallbackFonts?: FontSource[];
  /** Use the bundled Unicode font for characters nothing else can draw (covers the rupee sign). Default true. */
  bundledFallbackFont?: boolean;
  /**
   * A word no font in the PDF can draw (emoji; Arabic, Hebrew, Chinese, Japanese, Korean or Thai
   * set in the computer's own fonts) is drawn by the browser as a high-resolution picture, with its
   * text attached so it can still be copied and searched. False draws "?" instead. Default true.
   */
  /**
   * Password protection, AES-256: `{ userPassword: 'to open', ownerPassword: 'to change',
   * permissions: { print: true, copy: false } }`. Default none.
   */
  protect?: EncryptOptions;
  /**
   * A tagged (accessible) PDF: headings, paragraphs, lists, tables and images with alt text are
   * marked for screen readers and reflowing viewers, and backgrounds, borders, headers, footers and
   * watermarks as decoration they skip (what PDF/UA and WCAG ask for). Default false: it makes the
   * file about a fifth larger.
   */
  tagged?: boolean;
  rasterFallback?: boolean;
  /**
   * Use the bundled Inter (all weights, with ₹) when the page's text is set in Inter but the page
   * declares no `@font-face` for it that can be read (Inter installed on the computer, or loaded by
   * a cross-origin stylesheet). Default true.
   */
  bundledInter?: boolean;
  /** Overrides the automatically loaded fontkit. */
  fontkit?: unknown;
  images?: ImagesConfig;
  /** Make links clickable. Default true. */
  links?: boolean;
  /** Options for the 'flow' layout. */
  flow?: FlowConfig;
  /** Print warnings (blocked images, missing fonts) to the console. Default true. */
  logWarnings?: boolean;
  /**
   * Called while the page is measured, with the share done from 0 to 1: for a progress bar on a
   * long document. Measuring also pauses now and then so the page stays responsive.
   */
  onProgress?: (done: number) => void;
  /** What happens after `downloadPdf` saves the file. */
  download?: DownloadConfig;
  /** Title, author and other document properties. */
  metadata?: MetadataConfig;
  /**
   * A bookmark outline (the viewer's sidebar) built from the headings. `true` (default) uses
   * `<h1>`-`<h3>`; a number sets the deepest level; `false` turns it off.
   */
  outline?: boolean | number;
};

export type PdfResult = {
  bytes: Uint8Array;
  pageCount: number;
  /** Things worth fixing: images the browser blocked, fonts that failed to load. */
  warnings: string[];
  /** Effects the page uses that are not drawn (box-shadow, transforms...). Informational. */
  notes: string[];
};

export type ResolvedRender = Required<
  Omit<RenderConfig, "contentWidth" | "view" | "phoneBreakpoint" | "phoneWidth">
> & { contentWidth: number | "auto" };

export type ResolvedPageText = {
  left?: string;
  center?: string;
  right?: string;
  fontSize: number;
  color: { r: number; g: number; b: number };
  fontFamily: string;
};

export type ResolvedConfig = {
  layout: "preserve" | "flow";
  page: {
    size: { width: number; height: number };
    mode: "continuous" | "paginated";
    maxHeight: number | null;
    margin: { top: number; bottom: number; left: number };
    background: { r: number; g: number; b: number } | null;
    header: ResolvedPageText | null;
    watermark: ResolvedWatermark | null;
    footer: ResolvedPageText | null;
    repeatTableHeaders: boolean;
    keepHeadingsWithNext: boolean;
    orphans: number;
    widows: number;
  };
  render: ResolvedRender | null;
  fonts: FontSource[] | "auto";
  fallbackFonts: FontSource[];
  bundledFallbackFont: boolean;
  rasterFallback: boolean;
  tagged: boolean;
  protect: EncryptOptions | null;
  bundledInter: boolean;
  fontkit: unknown;
  images: {
    resolution: {
      pixelRatio: number;
      jpegQuality: number;
      recompressAbove: number;
    } | null;
    loader: ImageLoader | undefined;
    maxSvgShapes: number;
    maxWordPictures: number;
  };
  links: boolean;
  flow: { oversized: "scale" | "overflow"; minFill: number };
  logWarnings: boolean;
  onProgress: ((done: number) => void) | null;
  metadata: MetadataConfig;
  /** deepest heading level in the outline; 0 for none */
  outlineLevels: number;
};

/** A widows/orphans setting: a whole number from 1 to 10, default 2. */
const lineCount = (n: number | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? Math.max(1, Math.min(10, Math.floor(n))) : 2;

const PAGE_TEXT_DEFAULTS = {
  fontSize: 9,
  color: { r: 0.42, g: 0.45, b: 0.5 },
  fontFamily: "Helvetica, sans-serif",
};

function resolvePageText(text: PageText | undefined | null): ResolvedPageText | null {
  if (!text) return null;
  if (typeof text === "string") return { ...PAGE_TEXT_DEFAULTS, center: text };
  const { fontSize, color, fontFamily, left, center, right } = text;
  if (!left && !center && !right) return null;
  return {
    ...(left ? { left } : {}),
    ...(center ? { center } : {}),
    ...(right ? { right } : {}),
    fontSize: fontSize && fontSize > 0 ? fontSize : PAGE_TEXT_DEFAULTS.fontSize,
    color: color ?? PAGE_TEXT_DEFAULTS.color,
    fontFamily: fontFamily || PAGE_TEXT_DEFAULTS.fontFamily,
  };
}

const PHONE_DEFAULTS = { breakpoint: 767, width: 430 };

/** Applies `render.view`: on a phone, 'responsive' lays the copy out at phone width. */
function resolveRender(render: RenderConfig = {}): ResolvedRender {
  const { view, phoneBreakpoint, phoneWidth, ...rest } = render;
  const resolved: ResolvedRender = { ...RENDER_DEFAULTS, ...rest };
  if (
    view === "responsive" &&
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    const isPhone = window.matchMedia(
      `(max-width: ${phoneBreakpoint ?? PHONE_DEFAULTS.breakpoint}px)`,
    ).matches;
    if (isPhone) {
      const width = phoneWidth ?? PHONE_DEFAULTS.width;
      resolved.viewportWidth = width;
      resolved.contentWidth = width;
    }
  }
  return resolved;
}

export const RENDER_DEFAULTS: ResolvedRender = {
  viewportWidth: 1440,
  contentWidth: "auto",
  minContentWidth: 900,
  maxContentWidth: 1200,
  theme: "light",
  media: "screen",
  hide: "[data-pdf-hide]",
  skip: "[data-pdf-skip]",
  expandScrollAreas: true,
};

export function resolveConfig(config: PdfConfig = {}): ResolvedConfig {
  const mode = config.page?.mode ?? "paginated";
  const size =
    typeof config.page?.size === "object"
      ? config.page.size
      : (PAGE_SIZES[config.page?.size ?? "A4"] ?? PAGE_SIZES.A4);
  const defaultMargin = mode === "continuous" ? 0 : 36;
  const m = config.page?.margin;
  const margin =
    typeof m === "number"
      ? { top: m, bottom: m, left: m }
      : {
          top: m?.top ?? defaultMargin,
          bottom: m?.bottom ?? m?.top ?? defaultMargin,
          left: m?.left ?? defaultMargin,
        };

  const images = config.images ?? {};
  return {
    layout: config.layout ?? "preserve",
    page: {
      size: { width: size.width, height: size.height },
      mode,
      maxHeight:
        config.page?.maxHeight && config.page.maxHeight > 0
          ? config.page.maxHeight
          : null,
      margin,
      background: config.page?.background ?? null,
      header: resolvePageText(config.page?.header),
      watermark: resolveWatermark(config.page?.watermark),
      footer: resolvePageText(config.page?.footer),
      repeatTableHeaders: config.page?.repeatTableHeaders ?? true,
      keepHeadingsWithNext: config.page?.keepHeadingsWithNext ?? true,
      orphans: lineCount(config.page?.orphans),
      widows: lineCount(config.page?.widows),
    },
    render: config.render === false ? null : resolveRender(config.render),
    fonts: config.fonts ?? "auto",
    fallbackFonts: config.fallbackFonts ?? [],
    bundledFallbackFont: config.bundledFallbackFont ?? true,
    rasterFallback: config.rasterFallback ?? true,
    tagged: config.tagged ?? false,
    protect: config.protect ?? null,
    bundledInter: config.bundledInter ?? true,
    fontkit: config.fontkit,
    images: {
      resolution:
        images.resample === false
          ? null
          : {
              pixelRatio: images.pixelRatio ?? IMAGE_DEFAULTS.pixelRatio,
              jpegQuality: images.quality ?? IMAGE_DEFAULTS.jpegQuality,
              recompressAbove:
                images.recompressAbove ?? IMAGE_DEFAULTS.recompressAbove,
            },
      loader: images.loader,
      maxSvgShapes: limitOf("images.maxSvgShapes", images.maxSvgShapes, 600),
      maxWordPictures: limitOf("images.maxWordPictures", images.maxWordPictures, 5000),
    },
    links: config.links ?? true,
    flow: {
      oversized: config.flow?.oversized ?? "scale",
      minFill: config.flow?.minFill ?? 0.4,
    },
    logWarnings: config.logWarnings ?? true,
    onProgress: typeof config.onProgress === "function" ? config.onProgress : null,
    metadata: config.metadata ?? {},
    outlineLevels:
      config.outline === false
        ? 0
        : typeof config.outline === "number"
          ? Math.max(0, Math.min(6, Math.floor(config.outline)))
          : 3,
  };
}
