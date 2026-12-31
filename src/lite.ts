/**
 * @kaisarsofi/html-to-pdf/lite
 *
 * HTML to PDF with no browser anywhere: not on the server, not the user's. For documents you write
 * yourself, such as invoices, quotes, statements and itineraries: HTML with ordinary CSS.
 *
 *   import { htmlToPdf } from '@kaisarsofi/html-to-pdf/lite';
 *   const { bytes } = await htmlToPdf('<h1>Invoice {{number}}</h1>', { data: { number: 42 } });
 *
 * It lays the page out itself, so it knows a documented part of CSS (docs/lite.md) and says in
 * `warnings` what it left out. For anything a browser already shows, or a design that needs all of
 * CSS, use the other entry points. Runs in Node 18+, Bun, Deno, serverless functions and edge runtimes.
 */

import { resolveConfig, type PdfConfig, type PdfResult } from "./config.js";
import type { FontSource } from "./core/font-registry.js";
import { lengthToPt, parsePageSize, withPageRule } from "./core/page-rule.js";
import { limitOf, resolveLimits, type LayoutLimits } from "./core/limits.js";
import { renderLayoutPdf } from "./core/render.js";
import { fontOf } from "./lite/context.js";
import { USER_AGENT_CSS, cascade, parseStyleSheet, type Computed, type FontFace, type StyleSheet } from "./lite/css.js";
import { createMeasurer, type FontStyle } from "./lite/fonts.js";
import { parseHtml, type LiteElement } from "./lite/html.js";
import { layoutDocument } from "./lite/layout.js";
import { fillTemplate } from "./lite/template.js";
import { onPool, type PoolOption } from "./on-pool.js";

/** An image's bytes (PNG, JPEG or SVG) by its `src`, or null when there is none. */
export type LiteImageSource =
  | Record<string, Uint8Array>
  | ((src: string) => Uint8Array | null | undefined | Promise<Uint8Array | null | undefined>);

/** The limits that apply without a layout from a browser. */
export type LiteLimits = Pick<LayoutLimits, "maxPages" | "maxImagePixels" | "maxShapes">;

export type LiteOptions = Pick<PdfConfig, "page" | "metadata" | "links" | "outline" | "tagged" | "protect" | "bundledFallbackFont"> & PoolOption & {
  /**
   * Fills `{{ }}` in the HTML: `{{ customer.name }}`, `{{#each items}} … {{/each}}`, `{{#if paid}} …
   * {{else}} … {{/if}}`. Values are HTML-escaped; `{{{ html }}}` is not, for HTML you trust.
   * Without `data`, `{{` is ordinary text.
   */
  data?: unknown;
  /** More CSS, after the document's own. */
  css?: string;
  /**
   * Images by `src`: a map, or a function that loads one (from disk, a bucket, a URL you trust).
   * `data:` URLs need nothing. The engine itself never fetches.
   */
  images?: LiteImageSource;
  /** Fonts by CSS family name, as bytes: TTF, OTF, WOFF or WOFF2, static or variable. */
  fonts?: FontSource[];
  /** Fonts for characters nothing else can draw. The bundled Noto Sans follows these. */
  fallbackFonts?: FontSource[];
  /**
   * `maxPages` (1,000), `maxImagePixels` of one image (100 million; a larger one is left out) and
   * `maxShapes`, the elements drawn of one SVG (20,000). `Infinity` switches one off.
   */
  limits?: LiteLimits;
  /** The same as `limits.maxPages`, which wins. */
  maxPages?: number;
  /** Overrides the automatically loaded fontkit. */
  fontkit?: unknown;
};

let browserSheet: StyleSheet | undefined;

/** Writes HTML as a PDF. See `LiteOptions`, and docs/lite.md for the CSS it knows. */
export async function htmlToPdf(html: string, options: LiteOptions = {}): Promise<PdfResult> {
  return onPool(options, (pool) => pool.htmlToPdf(html, options), () => writeHere(html, options));
}

async function writeHere(html: string, options: LiteOptions): Promise<PdfResult> {
  const { layout, cfg, m, doc, warnings, limits } = await layoutHtml(html, options);
  return renderLayoutPdf(layout, cfg, {
    fonts: m.fonts,
    fallbackFonts: m.fallbackFonts,
    ...(doc.title ? { title: doc.title } : {}),
    ...(doc.lang ? { language: doc.lang } : {}),
    fetch: false,
    warnings,
    maxPages: limits.maxPages,
  });
}

/** @internal The laid out document, before it is written. */
export async function layoutHtml(html: string, options: LiteOptions = {}) {
  if (typeof html !== "string") {
    throw new TypeError(`html-to-pdf: htmlToPdf() takes the HTML as a string, not ${html === null ? "null" : typeof html}`);
  }
  const { maxPages, maxImagePixels, maxShapes } = options.limits ?? {};
  const limits = resolveLimits({ maxPages: limitOf("maxPages", options.maxPages, 1000) }, { maxPages, maxImagePixels, maxShapes });
  const doc = parseHtml(options.data === undefined ? html : fillTemplate(html, options.data));
  const sheets = [...doc.styles, ...(options.css ? [options.css] : [])].map((css) => parseStyleSheet(css));
  const styles = cascade(doc.root, [(browserSheet ??= parseStyleSheet(USER_AGENT_CSS)), ...sheets]);

  const { images, svgs } = await loadImages(doc.root, options.images);
  for (const svg of svgs.values()) {
    // A picture has only its own styles, and its text must be measured like any other.
    for (const [el, style] of cascade(svg.root, [browserSheet, ...svg.styles.map((css) => parseStyleSheet(css))])) styles.set(el, style);
  }

  const warnings: string[] = [];
  if (doc.stylesheetLinks.length) warnings.push("html-to-pdf: <link> style sheets are not loaded; pass their text as `css`");
  warnings.push(...unsupported(doc.root, styles));

  const faces = embeddedFaces(sheets.flatMap((s) => s.fontFaces), options.fonts ?? []);
  const fonts = [...(options.fonts ?? []), ...faces];

  const families = new Set<string>();
  for (const s of styles.values()) if (s["font-family"]) families.add(s["font-family"]);
  const m = await createMeasurer({
    fonts,
    families,
    ...(options.fallbackFonts ? { fallbackFonts: options.fallbackFonts } : {}),
    ...(options.fontkit ? { fontkit: options.fontkit } : {}),
    ...(options.bundledFallbackFont === false ? { bundledFallback: false } : {}),
  });
  const font = (s: Computed) => fontOf(m, s);
  await m.prepare([doc, ...svgs.values()].flatMap(({ root }) => textByFont(root, styles, font)));
  if (m.missing.size) {
    warnings.push(`html-to-pdf: no font was given for ${[...m.missing].map((f) => `"${f}"`).join(", ")}; the next family in the list, or a built-in font, is used. Pass it in \`fonts\`.`);
  }

  const page = withPageRule(options.page, options.page?.cssPageRule === false || options.page?.mode === "continuous" ? {} : pageRule(sheets));
  const cfg = resolveConfig({
    ...(page ? { page } : {}),
    ...(options.metadata ? { metadata: options.metadata } : {}),
    ...(options.links !== undefined ? { links: options.links } : {}),
    ...(options.outline !== undefined ? { outline: options.outline } : {}),
    ...(options.tagged !== undefined ? { tagged: options.tagged } : {}),
    ...(options.protect ? { protect: options.protect } : {}),
    ...(options.bundledFallbackFont !== undefined ? { bundledFallbackFont: options.bundledFallbackFont } : {}),
    ...(options.fontkit ? { fontkit: options.fontkit } : {}),
    logWarnings: false,
  });
  const width = (cfg.page.size.width - cfg.page.margin.left * 2) / 0.75;
  if (!(width > 0) || cfg.page.size.height <= cfg.page.margin.top + cfg.page.margin.bottom) {
    throw new Error("html-to-pdf: the page's margins leave no room for content");
  }

  const { layout, warnings: found } = layoutDocument(doc.root, styles, m, width, images, cfg.tagged, limits, new Map([...svgs].map(([src, { svg }]) => [src, svg])));
  warnings.push(...found.map((w) => `html-to-pdf: ${w}`));

  return { layout, cfg, m, doc, warnings, limits };
}

/** `root` and everything in it; without what is inside each <svg>, if `htmlOnly`. */
function* elementsOf(root: LiteElement, htmlOnly = false): Generator<LiteElement> {
  yield root;
  if (htmlOnly && root.tag === "svg") return;
  for (const c of root.children) if (c.kind === "element") yield* elementsOf(c, htmlOnly);
}

/** Every character of the document, by the font it is set in. */
function textByFont(root: LiteElement, styles: Map<LiteElement, Computed>, font: (s: Computed) => FontStyle) {
  const found = new Map<string, { style: FontStyle; chars: Set<string> }>();
  for (const el of elementsOf(root)) {
    const s = styles.get(el)!;
    const style = font(s);
    const key = `${style.fontFamily}|${style.fontWeight}|${style.italic}`;
    let f = found.get(key);
    // Spaces, and what list numbers are made of.
    if (!f) found.set(key, (f = { style, chars: new Set(el.tag === "li" ? " .0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ" : " ") }));
    const changes = !!s["text-transform"] || !!style.smallCaps;
    for (const c of el.children) {
      if (c.kind !== "text") continue;
      for (const ch of changes ? c.text + c.text.toUpperCase() + c.text.toLowerCase() : c.text) f.chars.add(ch);
    }
  }
  return [...found.values()].map(({ style, chars }) => ({ style, text: [...chars].join("").replace(/[\s\u00ad\u200b]/g, " ") }));
}

const DATA_URL = /^data:/i;

function fromDataUrl(url: string): Uint8Array | null {
  try {
    const comma = url.indexOf(",");
    const body = decodeURIComponent(url.slice(comma + 1));
    if (!/;base64$/i.test(url.slice(0, comma).trim())) return new TextEncoder().encode(body);
    return Uint8Array.from(atob(body.replace(/\s/g, "")), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

type Svg = { root: LiteElement; svg: LiteElement; styles: string[] };

/** An SVG file, or null when the bytes are something else. */
function parseSvg(bytes: Uint8Array): Svg | null {
  if (!/<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 4096)))) return null;
  const { root, styles } = parseHtml(new TextDecoder().decode(bytes));
  for (const el of elementsOf(root)) if (el.tag === "svg") return { root, svg: el, styles };
  return null;
}

async function loadImages(root: LiteElement, given: LiteImageSource | undefined): Promise<{ images: Map<string, Uint8Array>; svgs: Map<string, Svg> }> {
  const srcs = new Set<string>();
  for (const el of elementsOf(root)) if (el.tag === "img" && el.attrs.src) srcs.add(el.attrs.src);
  const images = new Map<string, Uint8Array>();
  const svgs = new Map<string, Svg>();
  await Promise.all(
    [...srcs].map(async (src) => {
      let bytes: Uint8Array | null | undefined;
      if (given && typeof given !== "function" && Object.prototype.hasOwnProperty.call(given, src)) bytes = given[src];
      else if (DATA_URL.test(src)) bytes = fromDataUrl(src);
      else if (typeof given === "function") bytes = await given(src);
      if (!bytes?.byteLength) return;
      // A copy: a Node Buffer shares its memory, and pdf-lib reads a JPEG's from the start.
      const copy = new Uint8Array(bytes);
      const svg = copy[0] === 0x89 || copy[0] === 0xff ? null : parseSvg(copy);
      if (svg) svgs.set(src, svg);
      else images.set(src, copy);
    }),
  );
  return { images, svgs };
}

/** `@font-face` rules whose file is inside the CSS, as a `data:` URL. */
function embeddedFaces(faces: FontFace[], given: FontSource[]): FontSource[] {
  const names = new Set(given.map((f) => f.family.toLowerCase()));
  const out: FontSource[] = [];
  for (const f of faces) {
    if (names.has(f.family.toLowerCase())) continue;
    const url = /url\(\s*["']?(data:[^"')]+)["']?\s*\)/i.exec(f.src)?.[1];
    const bytes = url ? fromDataUrl(url) : null;
    if (bytes) out.push({ family: f.family, bytes, ...(f.weight ? { weight: f.weight } : {}), ...(f.style?.startsWith("italic") ? { style: "italic" as const } : {}) });
  }
  return out;
}

/** `size` and margins of the documents' `@page` rules, later ones winning. */
function pageRule(sheets: StyleSheet[]): Parameters<typeof withPageRule>[1] {
  const out: Parameters<typeof withPageRule>[1] = {};
  const margin: { top?: number; bottom?: number; left?: number } = {};
  for (const { page } of sheets) {
    if (!page) continue;
    const size = parsePageSize(page.get("size")?.value ?? "auto");
    if (size) out.size = size;
    for (const side of ["right", "left", "top", "bottom"] as const) {
      const pt = lengthToPt(page.get(`margin-${side}`)?.value ?? "");
      // Left and right are the same here; `margin-left` wins.
      if (pt !== null && pt >= 0) margin[side === "right" ? "left" : side] = pt;
    }
  }
  if (Object.keys(margin).length) out.margin = margin;
  return out;
}

const LEFT_OUT = new Set(["canvas", "video", "iframe", "object", "embed", "input", "select"]);

/** What the document asks for that this engine does not do, once each. */
function unsupported(root: LiteElement, styles: Map<LiteElement, Computed>): string[] {
  const css = new Set<string>();
  const tags = new Set<string>();
  let rtl = false;
  for (const el of elementsOf(root, true)) {
    if (LEFT_OUT.has(el.tag)) tags.add(el.tag);
    const s = styles.get(el)!;
    if (s.display === "none") continue;
    if (/^(absolute|fixed|sticky)$/.test(s.position ?? "")) css.add(`position: ${s.position} (left in the flow)`);
    if (/^(left|right)$/.test(s.float ?? "")) css.add("float (use display: flex)");
    for (const k of ["transform", "text-shadow", "filter", "clip-path", "column-count", "columns", "writing-mode"]) {
      const v = s[k];
      if (v && !/^(none|auto|1|horizontal-tb)$/.test(v)) css.add(k);
    }
    if (!rtl) rtl = el.children.some((c) => c.kind === "text" && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.test(c.text));
  }
  return [
    ...(css.size ? [`html-to-pdf: lite mode does not support ${[...css].join(", ")}`] : []),
    ...(tags.size ? [`html-to-pdf: lite mode left out ${[...tags].map((t) => `<${t}>`).join(", ")}`] : []),
    ...(rtl ? ["html-to-pdf: right-to-left scripts are not shaped in lite mode"] : []),
  ];
}

export { fillTemplate };
export { DEFAULT_LIMITS } from "./core/limits.js";
export { PAGE_SIZES } from "./config.js";
export type { MetadataConfig, PageConfig, PageMargin, PageSize, PageText, PdfResult } from "./config.js";
export type { FontSource } from "./core/font-registry.js";
