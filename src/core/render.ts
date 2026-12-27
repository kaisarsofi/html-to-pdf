/**
 * render.ts
 *
 * The second half of the pipeline: a measured layout in, PDF bytes out. Chooses the page breaks
 * and draws the pages. It never touches the DOM, so the same code runs in the browser (right
 * after measuring) and on a server (on a layout the browser measured and sent).
 */

import type { ResolvedConfig, PdfResult } from "../config.js";
import type { FontSource } from "./font-registry.js";
import type { Layout } from "./layout-types.js";
import { LayoutError } from "./limits.js";
import type { ImageLoader } from "./image-embed.js";
import { writeLayoutPdf } from "./layout-writer.js";
import { MAX_PAGE_PT, planPages, type AvoidBand, type PagePlan } from "./page-breaker.js";

const PX_TO_PT = 72 / 96;

export type RenderExtras = {
  fonts: FontSource[];
  fallbackFonts: FontSource[];
  /** the page's `<title>`, the default PDF title and the `{title}` token */
  title?: string;
  /** the page's `<html lang>`, the default PDF language */
  language?: string;
  /** false: never fetch image or font URLs (a server rendering a client's layout) */
  fetch?: boolean;
  imageLoader?: ImageLoader;
  /** warnings found before rendering (while measuring), reported with the result */
  warnings?: string[];
  /** refuse to write more pages than this */
  maxPages?: number;
  /** refuse a font that unpacks to more bytes than this */
  maxUnpackedFontBytes?: number;
};

export type PageGeometry = {
  pageWidthPt: number;
  pageHeightPt: number;
  /** PDF points per CSS px */
  scale: number;
  plan: PagePlan;
  warnings: string[];
};

const noRoom = () => new LayoutError("the page's margins leave no room for content");

/** Where the pages break, and at what scale and page size the document is drawn. */
export function planLayoutPages(
  layout: Layout,
  cfg: ResolvedConfig,
  maxPages = Infinity,
): PageGeometry {
  const { size, margin } = cfg.page;
  const warnings: string[] = [];
  const avoid = [
    ...(cfg.page.keepHeadingsWithNext
      ? layout.avoid
      : layout.avoid.filter((a) => !a.keep)),
    ...lineBands(layout.paragraphs ?? [], cfg.page.orphans, cfg.page.widows),
  ];
  const repeats = cfg.page.repeatTableHeaders
    ? (layout.repeats ?? []).map((r, id) => ({
        from: r.headBottom,
        to: r.bottom,
        height: r.headBottom - r.headTop,
        id,
      }))
    : [];
  const forced = layout.breaks ?? [];

  const continuousHeightPt =
    layout.height * PX_TO_PT + margin.top + margin.bottom;
  const limit = Math.min(MAX_PAGE_PT, cfg.page.maxHeight ?? Infinity);

  if (cfg.page.mode === "continuous" && continuousHeightPt <= limit) {
    // One page the exact size of the document at 1 CSS px = 0.75pt: nothing to cut.
    return {
      scale: PX_TO_PT,
      pageWidthPt: layout.width * PX_TO_PT + margin.left * 2,
      pageHeightPt: continuousHeightPt,
      plan: { cuts: [0, layout.height], repeat: [null] },
      warnings,
    };
  }
  if (cfg.page.mode === "continuous") {
    // Too tall for one page (the PDF limit, or the caller's maxHeight): equally wide, tall pages,
    // cut at safe lines, still drawn at the document's own scale.
    if (continuousHeightPt > MAX_PAGE_PT && !cfg.page.maxHeight) {
      warnings.push(
        "the document is too tall for one PDF page, so it was split into tall pages.",
      );
    }
    const pageHeightPt = Math.min(limit, MAX_PAGE_PT);
    if (pageHeightPt <= margin.top + margin.bottom) throw noRoom();
    return {
      scale: PX_TO_PT,
      pageWidthPt: layout.width * PX_TO_PT + margin.left * 2,
      pageHeightPt,
      plan: planPages({
        totalHeight: layout.height,
        pageHeight: (pageHeightPt - margin.top - margin.bottom) / PX_TO_PT,
        avoid,
        repeats,
        maxPages,
      }),
      warnings,
    };
  }
  if (size.width <= margin.left * 2 || size.height <= margin.top + margin.bottom) throw noRoom();
  // Paginated: fit the document's width to the page's content width; the height follows.
  const scale = (size.width - margin.left * 2) / layout.width;
  return {
    scale,
    pageWidthPt: size.width,
    pageHeightPt: size.height,
    plan: planPages({
      totalHeight: layout.height,
      pageHeight: (size.height - margin.top - margin.bottom) / scale,
      avoid,
      forced,
      repeats,
      maxPages,
    }),
    warnings,
  };
}

/**
 * Keep-together bands over a paragraph's first `orphans` and last `widows` lines, so a page never
 * ends after fewer than `orphans` of its lines, nor starts with fewer than `widows`.
 */
export function lineBands(
  paragraphs: number[][],
  orphans: number,
  widows: number,
): AvoidBand[] {
  const bands: AvoidBand[] = [];
  for (const flat of paragraphs) {
    const n = flat.length / 2;
    if (n < 2) continue;
    const top = (i: number) => flat[i * 2]!;
    const bottom = (i: number) => flat[i * 2 + 1]!;
    if (orphans > 1) bands.push({ top: top(0), bottom: bottom(Math.min(orphans, n) - 1) });
    if (widows > 1) bands.push({ top: top(Math.max(0, n - widows)), bottom: bottom(n - 1) });
  }
  return bands;
}

export async function renderLayoutPdf(
  layout: Layout,
  cfg: ResolvedConfig,
  extras: RenderExtras,
): Promise<PdfResult> {
  if (!(layout.width > 0) || !(layout.height > 0)) {
    throw new Error(
      "html-to-pdf: the element has no size. Is it rendered and visible?",
    );
  }
  if (!cfg.links)
    layout = { ...layout, prims: layout.prims.filter((p) => p.type !== "link") };

  const geometry = planLayoutPages(layout, cfg, extras.maxPages);
  const pages = geometry.plan.cuts.length - 1;
  if (extras.maxPages !== undefined && pages > extras.maxPages) {
    throw new LayoutError(`the document would have ${pages} pages, more than the limit of ${extras.maxPages}; raise limits.maxPages`);
  }

  const { margin } = cfg.page;
  const title = cfg.metadata.title ?? extras.title;
  const language = cfg.metadata.language ?? extras.language;
  const fetchAllowed = extras.fetch !== false;
  const warnings = [...(extras.warnings ?? []), ...geometry.warnings];

  // Without fetching, a font is only usable if its bytes came with it.
  const usable = (list: FontSource[]) =>
    fetchAllowed ? list : list.filter((f) => f.bytes);
  const fonts = usable(extras.fonts);
  const fallbackFonts = usable(extras.fallbackFonts);

  const written = await writeLayoutPdf(layout, {
    pageWidthPt: geometry.pageWidthPt,
    pageHeightPt: geometry.pageHeightPt,
    marginTopPt: margin.top,
    marginBottomPt: margin.bottom,
    marginLeftPt: margin.left,
    cuts: geometry.plan.cuts,
    pageRepeats: geometry.plan.repeat,
    scale: geometry.scale,
    fonts,
    fallbackFonts,
    bundledFallback: cfg.bundledFallbackFont,
    fontkit: cfg.fontkit,
    ...(extras.maxUnpackedFontBytes !== undefined ? { maxUnpackedFontBytes: extras.maxUnpackedFontBytes } : {}),
    ...(extras.imageLoader ? { imageLoader: extras.imageLoader } : {}),
    imageResolution: cfg.images.resolution ?? false,
    pageBackground: cfg.page.background,
    header: cfg.page.header,
    footer: cfg.page.footer,
    watermark: cfg.page.watermark,
    ...(title ? { title } : {}),
    date: new Date().toISOString().slice(0, 10),
    outlineLevels: cfg.outlineLevels,
    tagged: cfg.tagged,
    encrypt: cfg.protect,
    metadata: {
      ...cfg.metadata,
      ...(title ? { title } : {}),
      ...(language ? { language } : {}),
    },
    fetch: fetchAllowed,
  });

  return {
    bytes: written.bytes,
    pageCount: written.pageCount,
    warnings: [...warnings, ...written.warnings],
    notes: layout.notes,
  };
}
