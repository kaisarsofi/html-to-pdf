/**
 * The measuring half of the library: runs in a browser, reads the element's real layout, and
 * returns it as plain JSON (`extractLayout`). It never imports pdf-lib, so it stays small enough to
 * inject into a headless page.
 */

import {
  RENDER_DEFAULTS,
  resolveConfig,
  type PdfConfig,
  type ResolvedConfig,
} from "./config.js";
import {
  discoverUnembeddableFonts,
  discoverWebFonts,
  facesForText,
  type FontSource,
} from "./core/font-discovery.js";
import { IMAGE_DEFAULTS, resolveImageSources } from "./core/image-embed.js";
import { analyzeLayout } from "./core/layout-extractor.js";
import { unicodeRangeCovers } from "./core/font-discovery.js";
import { readPageRule, withPageRule } from "./core/page-rule.js";
import { fitImage } from "./core/layout-math.js";
import type { FieldBox, ImagePrim, Layout } from "./core/layout-types.js";
import {
  LAYOUT_FORMAT,
  LAYOUT_VERSION,
  serializeFonts,
  encodeBands,
  encodePrims,
  round,
  type LayoutConfig,
  type PdfLayout,
} from "./core/wire.js";
import {
  createDesktopRender,
  type DesktopRender,
} from "./render/desktop-frame.js";

/** The config with page size and margins the caller left unset taken from CSS `@page`. */
export function withCssPage(config: PdfConfig, doc: Document): PdfConfig {
  if (config.page?.cssPageRule === false || config.page?.mode === "continuous")
    return config;
  const page = withPageRule(config.page, readPageRule(doc));
  return page === config.page ? config : { ...config, page: page! };
}

/**
 * What the measurement leaves out. In the desktop copy, `render.hide` elements were already
 * removed; drawing the live element (`render: false`) there is no copy to remove them from, so
 * they are skipped instead, along with `[data-pdf-skip]`.
 */
export function skipSelector(cfg: ResolvedConfig): string {
  return cfg.render
    ? cfg.render.skip
    : `${RENDER_DEFAULTS.skip}, ${RENDER_DEFAULTS.hide}`;
}

export function resolveSource(source: Element | string): Element {
  if (typeof source !== "string") {
    if (!source) throw new Error("html-to-pdf: no element was given.");
    return source;
  }
  const found = document.querySelector(source);
  if (!found) throw new Error(`html-to-pdf: no element matches "${source}".`);
  return found;
}

export function fontsFor(cfg: ResolvedConfig, doc: Document): FontSource[] {
  return cfg.fonts === "auto" ? discoverWebFonts(doc) : cfg.fonts;
}

/** True when `fonts` has a face of the family to embed (any format, static or variable). */
export function hasStaticFace(fonts: FontSource[], family: string): boolean {
  return fonts.some((f) => f.family.toLowerCase() === family);
}

/**
 * With automatic fonts, tells the caller once if text on the page uses a font that is only
 * available in a format that cannot be embedded (EOT, SVG fonts), instead of silently substituting.
 */
export function unembeddableFontWarning(
  cfg: ResolvedConfig,
  doc: Document,
  usedFamilies: Set<string>,
  interBundled = false,
): string[] {
  if (cfg.fonts !== "auto") return [];
  const blocked = discoverUnembeddableFonts(doc).filter(
    (family) =>
      usedFamilies.has(family.toLowerCase()) &&
      !(interBundled && family.toLowerCase() === "inter"),
  );
  if (!blocked.length) return [];
  return [
    `html-to-pdf: the page's font ${blocked.map((f) => `"${f}"`).join(", ")} is only available as EOT or SVG, which cannot be embedded, so a standard font is used instead. ` +
      `For exact text, pass a TTF, OTF, WOFF or WOFF2 file in the "fonts" option (see the README, "Fonts").`,
  ];
}

function familiesUsed(layout: {
  prims: { type: string; style?: { fontFamily: string } }[];
}): Set<string> {
  const used = new Set<string>();
  for (const p of layout.prims) {
    if (p.type !== "text" || !p.style) continue;
    used.add(
      (p.style.fontFamily.split(",")[0] ?? "")
        .trim()
        .replace(/^["']|["']$/g, "")
        .toLowerCase(),
    );
  }
  return used;
}

/** Families the page's text and the header/footer are set in, lower-cased. */
function familiesFor(layout: Layout, cfg: ResolvedConfig): Set<string> {
  const used = familiesUsed(layout);
  for (const deco of [cfg.page.header, cfg.page.footer]) {
    if (deco) used.add(primaryFamilyName(deco.fontFamily));
  }
  return used;
}

/** Every character the PDF will contain: the page's text, and the header's and footer's. */
function codePointsOf(layout: Layout, cfg: ResolvedConfig, title?: string): Set<number> {
  const texts = layout.prims.map((p) =>
    p.type !== "text" ? "" : p.style.smallCaps ? p.text + p.text.toUpperCase() : p.text,
  );
  for (const deco of [cfg.page.header, cfg.page.footer]) {
    if (deco) texts.push(deco.left ?? "", deco.center ?? "", deco.right ?? "");
  }
  texts.push(cfg.page.watermark?.text ?? "", cfg.metadata.title ?? "", title ?? "");
  const found = new Set<number>();
  for (const text of texts) for (const ch of text) found.add(ch.codePointAt(0)!);
  return found;
}

const primaryFamilyName = (list: string) =>
  (list.split(",")[0] ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .toLowerCase();

/** The element's measured layout, and the fonts it needs. Browser only. */
export async function measure(root: Element, cfg: ResolvedConfig, doc: Document) {
  const pageFonts = fontsFor(cfg, doc);
  // Code points a font with a declared unicode-range is known to have (one without a range may
  // have anything, so it is not counted on: its words get a picture too, used only if needed).
  const ranges = [...pageFonts, ...cfg.fallbackFonts]
    .map((f) => f.unicodeRange)
    .filter((r): r is string => !!r);
  const layout = await analyzeLayout(root, {
    skip: skipSelector(cfg),
    tags: cfg.tagged,
    maxSvgShapes: cfg.images.maxSvgShapes,
    ...(cfg.onProgress ? { onProgress: cfg.onProgress } : {}),
    rasterText: cfg.rasterFallback
      ? { covered: (cp) => ranges.some((r) => unicodeRangeCovers(r, cp)), max: cfg.images.maxWordPictures }
      : false,
  });
  if (!layout.width || !layout.height) {
    throw new Error(
      "html-to-pdf: the element has no size. Is it rendered and visible?",
    );
  }
  const used = familiesFor(layout, cfg);
  const inter =
    cfg.bundledInter && used.has("inter") && !hasStaticFace(pageFonts, "inter");
  return {
    layout,
    used,
    pageFonts,
    inter,
    title: doc.title?.trim() || undefined,
    language: doc.documentElement?.lang?.trim() || undefined,
  };
}

/**
 * Measures an element in the browser and returns its layout as plain JSON, for a server to write
 * the PDF with `renderLayout()` from `@kaisarsofi/html-to-pdf/server`, with no browser there:
 *
 *   const layout = await extractLayout('#invoice', { page: { footer: 'Page {page} of {pages}' } });
 *   await fetch('/api/pdf', { method: 'POST', body: JSON.stringify(layout) });
 *
 * Images and fonts travel inside it (fetched and sized here, where the browser can read them), so
 * the server never requests anything. The result renders to the same PDF `generatePdf` would make.
 */
export async function extractLayout(
  source: Element | string,
  config: PdfConfig = {},
): Promise<PdfLayout> {
  if (config.layout === "flow") {
    throw new Error(
      "html-to-pdf: extractLayout supports the default 'preserve' layout only.",
    );
  }
  const element = resolveSource(source);
  const doc = element.ownerDocument;
  config = withCssPage(config, doc);
  const cfg = resolveConfig(config);

  let render: DesktopRender | null = null;
  try {
    let root: Element = element;
    if (cfg.render) {
      render = await createDesktopRender(element, cfg.render);
      root = render.root;
    }
    const m = await measure(root, cfg, doc);
    const warnings = unembeddableFontWarning(cfg, doc, m.used, m.inter);

    // Images: fetched and sized here, where the browser can read them.
    const imageCfg = cfg.images.resolution
      ? { ...IMAGE_DEFAULTS, ...cfg.images.resolution }
      : null;
    await resolveImageSources(m.layout.prims as ImagePrim[], {
      ...(cfg.images.loader ? { loader: cfg.images.loader } : {}),
      config: imageCfg,
      warnings,
      requiredWidth: (p) =>
        imageCfg
          ? fitImage(
              p.naturalW,
              p.naturalH,
              p.w,
              p.h,
              p.fit ?? "fill",
              p.posX ?? 0.5,
              p.posY ?? 0.5,
            ).w * imageCfg.pixelRatio
          : 0,
    });
    const prims = m.layout.prims.filter(
      (p) => !(p.type === "image" && !p.bytes),
    );

    // Fonts: only the faces of families, and scripts, the document uses.
    const fonts = await serializeFonts(
      facesForText(
        m.pageFonts.filter((f) => m.used.has(f.family.toLowerCase())),
        codePointsOf(m.layout, cfg, m.title),
      ),
      warnings,
    );
    const fallbackFonts = await serializeFonts(cfg.fallbackFonts, warnings);
    const { prims: wirePrims, styles, shared, images } = encodePrims(prims);

    const layoutConfig: LayoutConfig = {};
    if (config.page) layoutConfig.page = config.page;
    if (config.links !== undefined) layoutConfig.links = config.links;
    if (config.metadata) layoutConfig.metadata = config.metadata;
    if (config.outline !== undefined) layoutConfig.outline = config.outline;
    if (config.tagged !== undefined) layoutConfig.tagged = config.tagged;
    if (config.bundledFallbackFont !== undefined)
      layoutConfig.bundledFallbackFont = config.bundledFallbackFont;

    const result: PdfLayout = {
      format: LAYOUT_FORMAT,
      version: LAYOUT_VERSION,
      width: m.layout.width,
      height: m.layout.height,
      prims: wirePrims,
      styles,
      shared,
      avoid: encodeBands(m.layout.avoid),
      paragraphs: round(m.layout.paragraphs ?? []) as number[][],
      breaks: round(m.layout.breaks ?? []) as number[],
      repeats: round(m.layout.repeats ?? []) as PdfLayout["repeats"],
      anchors: round(m.layout.anchors ?? {}) as Record<string, number>,
      headings: round(m.layout.headings ?? []) as PdfLayout["headings"],
      ...(m.layout.tags ? { tags: m.layout.tags } : {}),
      ...(m.layout.fields ? { fields: round(m.layout.fields) as FieldBox[] } : {}),
      notes: m.layout.notes,
      warnings,
      ...(m.title ? { title: m.title } : {}),
      ...(m.language ? { language: m.language } : {}),
      config: layoutConfig,
      fonts,
      fallbackFonts,
      bundledInter: m.inter,
      images,
    };
    if (cfg.logWarnings && warnings.length)
      console.warn("[html-to-pdf]", ...warnings);
    return result;
  } finally {
    render?.dispose();
  }
}

