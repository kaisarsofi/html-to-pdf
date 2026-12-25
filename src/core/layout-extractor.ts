/**
 * layout-extractor.ts
 *
 * DOM -> a flat, ordered list of paint primitives at their REAL positions
 * (CSS px, relative to the root's top-left). This is what the layout-preserving
 * mode draws from: backgrounds, gradients, borders, rounded clips, images, SVG
 * icons, links and text, in paint order.
 *
 * Nothing here decides pagination or touches PDF objects. It only reads what the
 * browser already laid out, so it works at whatever width the root was rendered
 * at. CSS transforms, clip-path shapes and outer box-shadows are drawn too. Effects that are still
 * unsupported (inset shadows, filters, pseudo-elements) are skipped and reported once in `notes`,
 * never silently drawn wrong.
 */

import { parseCssColor } from "./color.js";
import {
  alphaOnlyBands,
  gradientAxis,
  growRadii,
  matrixAbout,
  multiplyMatrix,
  parseBoxShadows,
  parseClipPath,
  parseGradient,
  parseTransformMatrix,
  parseTransformOrigin,
  resolveRadii,
  resolveStops,
  shadowLayers,
  splitFragmentsByLine,
  splitTopLevel,
  type CharBox,
  type Fragment,
  type Matrix2D,
  type Radii,
} from "./layout-math.js";
import type { AvoidBand } from "./page-breaker.js";
import { parseSvgPath, type PathSegment } from "./svg-path.js";
import { markerFor, ordinalOf } from "./markers.js";
import type { StructTag } from "./tagging.js";
import { mayNeedRaster, parseTextShadow, rasterizeShadows, rasterizeWord, type Shadow } from "./raster-text.js";
import {
  FIELD_NAME,
  isScopePrim,
  type FieldAlign,
  type FieldBox,
  type Heading,
  type Layout,
  type Matrix,
  type Prim,
  type TextPrim,
  type Rect,
  type RepeatBand,
  type TextInfo,
  type VectorPrim,
  type VectorShape,
} from "./layout-types.js";

const PX_TO_PT = 72 / 96;
/** `break-before` / `break-after` values that force a new page. */
const PAGE_BREAK = /^(page|always|left|right|recto|verso)$/;

type Win = Window & typeof globalThis;

const ascentCache = new Map<string, number>();
let ascentCtx: CanvasRenderingContext2D | null = null;
function ascentOf(style: CSSStyleDeclaration): number {
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const hit = ascentCache.get(font);
  if (hit !== undefined) return hit;
  const size = parseFloat(style.fontSize);
  let ascent = size * 0.8;
  try {
    ascentCtx ||= document.createElement("canvas").getContext("2d");
    if (ascentCtx) {
      ascentCtx.font = font;
      const m = ascentCtx.measureText("Hxg");
      ascent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent ?? ascent;
    }
  } catch {
    /* keep the estimate */
  }
  ascentCache.set(font, ascent);
  return ascent;
}

const css = (style: CSSStyleDeclaration, name: string): string =>
  style.getPropertyValue(name);

function transformText(text: string, mode: string): string {
  if (mode === "uppercase") return text.toUpperCase();
  if (mode === "lowercase") return text.toLowerCase();
  if (mode === "capitalize")
    return text.replace(
      /(^|[\s\-"'(])(\p{L})/gu,
      (_, a: string, b: string) => a + b.toUpperCase(),
    );
  return text;
}

async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("canvas.toBlob returned nothing");
  return new Uint8Array(await blob.arrayBuffer());
}

export type ExtractOptions = {
  /** Elements matching this selector (and their contents) are left out of the PDF. */
  skip?: string;
  /**
   * Also draw words that may lack a font as pictures (see raster-text.ts). `covered` says which
   * extra code points a font the PDF will have is known to draw; `scale` is device pixels per CSS
   * px; at most `max` words are drawn.
   */
  rasterText?: { covered?: (cp: number) => boolean; scale?: number; max?: number } | false;
  /** Record each word's and image's element role (`layout.tags`), for a tagged PDF. */
  tags?: boolean;
  /** Called as the page is measured, with the share done (0 to 1). */
  onProgress?: (done: number) => void;
};

/** How long measuring runs before letting the page respond to input again, in ms. */
const SLICE_MS = 30;

export async function analyzeLayout(
  root: Element,
  options: ExtractOptions = {},
): Promise<Layout> {
  const doc = root.ownerDocument;
  const win = doc.defaultView as Win;
  const rootRect = root.getBoundingClientRect();
  const ox = rootRect.left;
  const oy = rootRect.top;

  const prims: Prim[] = [];
  const avoid: AvoidBand[] = [];
  const breaks: number[] = [];
  const repeats: RepeatBand[] = [];
  const anchors: Record<string, number> = {};
  const headings: Heading[] = [];
  const notes: string[] = [];
  const fields: FieldBox[] = [];

  // Measuring a long page takes a while: hand the thread back now and then, so the page stays
  // responsive, and say how far it has got. Only the top-level document reports progress.
  const progress = options.onProgress;
  const total = progress ? Math.max(1, root.getElementsByTagName("*").length) : 1;
  let visited = 0;
  let sliceStart = Date.now();
  const tick = async () => {
    visited++;
    if (Date.now() - sliceStart < SLICE_MS) return;
    progress?.(Math.min(0.99, visited / total));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    sliceStart = Date.now();
  };

  // A heading (or anything with `break-after: avoid`) is kept with the first line of what follows
  // it: the band from its top to the bottom of the next piece of content placed below it.
  let keepFrom: { top: number; after: number } | null = null;
  /** Records one indivisible piece of content (a word, an image, an icon). */
  /**
   * CSS transforms in force, outermost first, each with the x range of its element: the page
   * breaker needs where content really ends up (a wide table shrunk to fit, say), not where its
   * untransformed box is.
   */
  const transformStack: { m: Matrix2D; x0: number; x1: number }[] = [];
  const band = (top: number, bottom: number, x0?: number, x1?: number): { top: number; bottom: number } => {
    const t = transformStack[transformStack.length - 1];
    if (!t) return { top, bottom };
    const [, b, , d, , f] = t.m;
    const xa = x0 ?? t.x0;
    const xb = x1 ?? t.x1;
    const ys = [b * xa + d * top + f, b * xb + d * top + f, b * xa + d * bottom + f, b * xb + d * bottom + f];
    return { top: Math.min(...ys), bottom: Math.max(...ys) };
  };
  const placed = (top0: number, bottom0: number) => {
    const { top, bottom } = band(top0, bottom0);
    avoid.push({ top, bottom });
    if (keepFrom && top >= keepFrom.after - 1) {
      avoid.push({ top: keepFrom.top, bottom, keep: true });
      keepFrom = null;
    }
  };

  // Words of each block of text, to find its lines (for widows and orphans).
  const blockOf = new WeakMap<Element, Element>();
  const blockWords = new Map<Element, number[]>();
  const blockFor = (el: Element): Element => {
    const hit = blockOf.get(el);
    if (hit) return hit;
    let block = el;
    while (block !== root && block.parentElement) {
      const display = win.getComputedStyle(block).display;
      if (display !== "inline" && display !== "contents") break;
      block = block.parentElement;
    }
    blockOf.set(el, block);
    return block;
  };
  const wordOf = (el: Element, top0: number, height0: number) => {
    const mapped = band(top0, top0 + height0);
    const top = mapped.top;
    const height = mapped.bottom - mapped.top;
    const block = blockFor(el);
    let list = blockWords.get(block);
    if (!list) blockWords.set(block, (list = []));
    list.push(top, top + height);
  };

  // Ids that links inside the root point to: those elements' positions are recorded as anchors.
  const linkedIds = new Set<string>();
  for (const a of Array.from(root.querySelectorAll("a[href^='#']"))) {
    const id = decodeURIComponent((a.getAttribute("href") || "").slice(1));
    if (id) linkedIds.add(id);
  }
  const noted = new Set<string>();
  const noteOnce = (key: string, message: string) => {
    if (noted.has(key)) return;
    noted.add(key);
    notes.push(message);
  };

  const rel = (r: {
    left: number;
    top: number;
    width: number;
    height: number;
  }): Rect => ({
    x: r.left - ox,
    y: r.top - oy,
    w: r.width,
    h: r.height,
  });
  const textStyleCache = new WeakMap<Element, TextInfo>();

  function textStyle(el: Element): TextInfo {
    const hit = textStyleCache.get(el);
    if (hit) return hit;
    const s = win.getComputedStyle(el);
    const ls = parseFloat(s.letterSpacing);
    const deco = decorationOf(el);
    const sx = s as CSSStyleDeclaration & { webkitTextFillColor?: string; webkitTextStrokeWidth?: string; webkitTextStrokeColor?: string };
    let color = parseCssColor(sx.webkitTextFillColor || s.color);
    if (color.a === 0) {
      // Gradient text (background-clip: text): drawn in the gradient's average colour.
      const fill = clippedGradientColor(el);
      if (fill) color = fill;
    }
    const strokeW = parseFloat(sx.webkitTextStrokeWidth || "0");
    const info: TextInfo = {
      fontSizePt: parseFloat(s.fontSize) * PX_TO_PT,
      bold: Number(s.fontWeight) >= 600 || s.fontWeight === "bold",
      italic: s.fontStyle === "italic",
      fontFamily: s.fontFamily,
      fontWeight: s.fontWeight,
      color,
      ascent: ascentOf(s),
      letterSpacingPt: Number.isFinite(ls) ? ls * PX_TO_PT : 0,
      transform: s.textTransform,
      underline: deco.underline,
      ...(deco.strike ? { strike: true } : {}),
      ...(deco.overline ? { overline: true } : {}),
      ...(deco.color ? { decoColor: deco.color } : {}),
      ...(deco.thickness ? { decoThickness: deco.thickness } : {}),
      ...(deco.style ? { decoStyle: deco.style } : {}),
      ...(strokeW > 0 ? { stroke: { w: strokeW, color: parseCssColor(sx.webkitTextStrokeColor || s.color) } } : {}),
      visible: s.visibility !== "hidden",
    };
    const caps = s.fontVariantCaps || (/small-caps/.test(s.fontVariant) ? "small-caps" : "normal");
    if (caps === "small-caps" || caps === "all-small-caps") info.smallCaps = caps === "all-small-caps" ? "all" : "lower";
    textStyleCache.set(el, info);
    return info;
  }

  type Deco = { underline: boolean; strike: boolean; overline: boolean; color?: TextInfo["color"]; thickness?: number; style?: TextInfo["decoStyle"] };
  const decoCache = new WeakMap<Element, Deco>();
  /**
   * The decorations drawn on an element's text: its own `text-decoration` and every ancestor's
   * (CSS propagates them to all in-flow descendants: the underline of an <a> runs under its <strong>),
   * up to an inline-block, float or positioned box, which they do not reach.
   */
  function decorationOf(el: Element): Deco {
    const hit = decoCache.get(el);
    if (hit) return hit;
    const s = win.getComputedStyle(el);
    const own = s.textDecorationLine || "none";
    const atomic =
      el === root ||
      /^inline-(block|flex|grid|table)$/.test(s.display) ||
      s.float !== "none" ||
      s.position === "absolute" ||
      s.position === "fixed";
    const inherited: Deco = !atomic && el.parentElement ? decorationOf(el.parentElement) : { underline: false, strike: false, overline: false };
    const deco: Deco = { ...inherited };
    if (own !== "none") {
      deco.underline ||= own.includes("underline");
      deco.strike ||= own.includes("line-through");
      deco.overline ||= own.includes("overline");
      const c = parseCssColor(s.textDecorationColor || s.color);
      const textColor = parseCssColor(s.color);
      deco.color = c.r !== textColor.r || c.g !== textColor.g || c.b !== textColor.b || c.a !== textColor.a ? c : undefined;
      const t = parseFloat(s.textDecorationThickness);
      deco.thickness = Number.isFinite(t) && t > 0 ? t : undefined;
      const style = s.textDecorationStyle;
      deco.style = style === "double" || style === "dotted" || style === "dashed" || style === "wavy" ? style : undefined;
    }
    decoCache.set(el, deco);
    return deco;
  }

  /** For gradient text: the average colour of the gradient an ancestor clips to its text. */
  function clippedGradientColor(el: Element): TextInfo["color"] | null {
    for (let e: Element | null = el; e; e = e === root ? null : e.parentElement) {
      const s = win.getComputedStyle(e);
      const clip = s.backgroundClip || (s as unknown as { webkitBackgroundClip?: string }).webkitBackgroundClip || "";
      if (!clip.includes("text")) continue;
      const colors = [...(s.backgroundImage || "").matchAll(/(rgba?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)|lab\([^)]*\)|lch\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b)/gi)].map((m) => parseCssColor(m[1]!));
      const solid = parseCssColor(s.backgroundColor);
      const list = colors.length ? colors : solid.a > 0 ? [solid] : [];
      if (!list.length) return null;
      const avg = (k: "r" | "g" | "b") => list.reduce((n, c) => n + c[k], 0) / list.length;
      return { r: avg("r"), g: avg("g"), b: avg("b"), a: 1 };
    }
    return null;
  }

  let rasterCount = 0;
  /** The word as a picture, when some character of it may have no font in the PDF. */
  function rasterFor(text: string, s: CSSStyleDeclaration, box: Rect, ascent: number): Uint8Array | undefined {
    const opt = options.rasterText;
    if (!opt || !mayNeedRaster(text, opt.covered)) return undefined;
    if (rasterCount >= (opt.max ?? 5000)) {
      noteOnce("raster-max", "more words than the limit needed drawing as pictures; the rest may show as \"?\"");
      return undefined;
    }
    rasterCount++;
    noteOnce(
      "raster",
      "some text uses characters no embedded font has (emoji, or a script whose font is the computer's own); " +
        "where no font in the PDF can draw a word it is drawn as a picture, with its text attached for copy and search. " +
        "Pass a font that has them in \"fallbackFonts\" for real text.",
    );
    const c = parseCssColor(s.color);
    return (
      rasterizeWord(
        doc,
        text,
        {
          font: `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`,
          color: `rgb(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)})`,
          letterSpacing: s.letterSpacing,
          direction: s.direction === "rtl" ? "rtl" : "ltr",
        },
        box,
        ascent,
        opt.scale ?? 3,
      ) ?? undefined
    );
  }

  // ---- structure, for a tagged PDF ----
  const tags: StructTag[] = [];
  const tagOf = new WeakMap<Element, number>();
  const CONTAINERS: Record<string, string> = {
    UL: "L", OL: "L", LI: "LI", TABLE: "Table", THEAD: "THead", TBODY: "TBody", TFOOT: "TFoot",
    TR: "TR", TD: "TD", TH: "TH", BLOCKQUOTE: "BlockQuote", SECTION: "Sect", ARTICLE: "Art",
    NAV: "Sect", ASIDE: "Sect", FIGURE: "Figure",
  };
  const ensureTag = (node: Element, role: string, alt?: string): number => {
    const hit = tagOf.get(node);
    if (hit !== undefined) return hit;
    let parent: number | undefined;
    for (let a = node === root ? null : node.parentElement; a; a = a === root ? null : a.parentElement) {
      const r = CONTAINERS[a.tagName];
      if (r) {
        parent = ensureTag(a, r);
        break;
      }
    }
    const index = tags.length;
    tags.push({ role, ...(parent !== undefined ? { parent } : {}), ...(alt ? { alt } : {}) });
    tagOf.set(node, index);
    return index;
  };
  /** The structure element a word of `el` belongs to: its block, by role. */
  const textTag = (el: Element): number | undefined => {
    if (!options.tags) return undefined;
    const block = blockFor(el);
    const name = block.tagName;
    const heading = /^H([1-6])$/.exec(name);
    const role = heading ? `H${heading[1]}` : CONTAINERS[name] && /^(LI|TD|TH)$/.test(name) ? CONTAINERS[name]! : name === "CAPTION" ? "Caption" : "P";
    return ensureTag(block, role);
  };
  /** An image's figure, with its alt text; none for a decorative one (alt=""). */
  const imageTag = (img: Element): number | undefined => {
    if (!options.tags) return undefined;
    const alt = img.getAttribute("alt") ?? img.getAttribute("aria-label") ?? img.getAttribute("title");
    if (!alt) return undefined;
    return ensureTag(img, "Figure", alt);
  };

  /** Overflow clips in force, innermost last, in root coordinates. */
  const clipStack: (Rect & { ellipsis: boolean; ellipsisDone?: boolean })[] = [];

  /** An ellipsis after the last word drawn inside `clip` (where the browser truncated, not us). */
  function appendEllipsis(el: Element, clip: Rect): void {
    for (let i = prims.length - 1; i >= 0; i--) {
      const p = prims[i]!;
      if (p.type !== "text") continue;
      if (p.x < clip.x - 0.5 || p.y < clip.y - 0.5 || p.y > clip.y + clip.h) break;
      const w = measureIn(win.getComputedStyle(el), "\u2026")?.width ?? p.h * 0.6;
      prims.splice(i + 1, 0, { ...p, text: "\u2026", x: Math.min(p.x + p.w, clip.x + clip.w - w), w, raster: undefined });
      return;
    }
  }

  function clampEllipsis(el: Element, clip: Rect, from: number): void {
    const words: number[] = [];
    for (let i = from; i < prims.length; i++) if (prims[i]!.type === "text") words.push(i);
    if (!words.length) return;
    const last = prims[words[words.length - 1]!] as TextPrim;
    // Only when something was cut off: the text ran past the bottom of the box.
    const range = doc.createRange();
    range.selectNodeContents(el);
    const all = rel(range.getBoundingClientRect());
    if (all.y + all.h <= clip.y + clip.h + 1) return;
    const ell = measureIn(win.getComputedStyle(el), "\u2026")?.width ?? last.h * 0.6;
    const lineTop = last.y;
    let k = words.length - 1;
    while (k > 0) {
      const p = prims[words[k]!] as TextPrim;
      if (Math.abs(p.y - lineTop) > p.h / 2) break;
      if (p.x + p.w + ell <= clip.x + clip.w + 0.5) break;
      prims.splice(words[k]!, 1);
      k--;
    }
    const keep = prims[words[k]!] as TextPrim;
    prims.splice(words[k]! + 1, 0, { ...keep, text: "\u2026", x: keep.x + keep.w, w: ell, raster: undefined });
  }

  /** The longest start of a word that, followed by "…", ends before `edge`. */
  function cutForEllipsis(node: Text, start: number, word: string, edge: number, info: TextInfo): { text: string; width: number } | null {
    const range = doc.createRange();
    const ell = measureIn(win.getComputedStyle(node.parentElement!), "\u2026")?.width ?? info.fontSizePt;
    let first = 0;
    for (let i = word.length; i > 0; i--) {
      range.setStart(node, start);
      range.setEnd(node, start + i);
      const r = rel(range.getBoundingClientRect());
      if (!first) first = r.x;
      if (r.x + r.w + ell <= edge + 0.5) return { text: word.slice(0, i), width: r.w + ell };
    }
    return word.length ? { text: "", width: ell } : null;
  }

  const shadowCache = new WeakMap<Element, Shadow[]>();
  /** The element's text-shadows (none for a transparent shadow colour). */
  function shadowsOf(el: Element): Shadow[] {
    let hit = shadowCache.get(el);
    if (!hit) {
      hit = parseTextShadow(win.getComputedStyle(el).textShadow).filter((sh) => parseCssColor(sh.color).a > 0);
      shadowCache.set(el, hit);
    }
    return hit;
  }

  let shadowCount = 0;
  /** A word's text-shadows, as a picture under it. */
  function emitTextShadows(el: Element, text: string, box: Rect, ascent: number, alpha: number): void {
    const shadows = shadowsOf(el);
    if (!shadows.length) return;
    if (shadowCount++ >= 5000) {
      noteOnce("shadow-max", "text-shadow is drawn for the first 5000 words only");
      return;
    }
    const s = win.getComputedStyle(el);
    const pic = rasterizeShadows(
      doc,
      text,
      { font: `${s.fontStyle} ${s.fontVariant} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`, color: "#000", letterSpacing: s.letterSpacing, direction: s.direction === "rtl" ? "rtl" : "ltr" },
      box,
      ascent,
      shadows,
      2,
    );
    if (!pic) return;
    prims.push({
      type: "image",
      x: box.x - pic.pad,
      y: box.y - pic.pad,
      w: box.w + pic.pad * 2,
      h: box.h + pic.pad * 2,
      radii: null,
      alpha,
      bytes: pic.bytes,
      fit: "fill",
      shadowOfText: true,
    });
  }

  /** Characters set upright in vertical text with the default `text-orientation: mixed`. */
  const UPRIGHT =
    /[\u1100-\u11FF\u2E80-\u303F\u3040-\u31FF\u3200-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE10-\uFE1F\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F000}-\u{1FAFF}\u{20000}-\u{3FFFF}]/u;

  /**
   * Text in a vertical writing mode. Each character is where the browser put it: upright ones
   * (Chinese, Japanese, Korean) one by one, and runs set sideways (Latin) drawn turned a quarter.
   */
  function emitVerticalText(node: Text, el: Element, alpha: number, info: TextInfo, s: CSSStyleDeclaration): void {
    const text = node.textContent ?? "";
    const range = doc.createRange();
    const allUpright = s.textOrientation === "upright";
    const allSideways = s.textOrientation === "sideways" || s.writingMode.startsWith("sideways");
    const anticlockwise = s.writingMode === "sideways-lr";
    const em = parseFloat(s.fontSize) || 16;
    const clip = () => clipStack[clipStack.length - 1];
    const outside = (b: Rect) => {
      const c = clip();
      return !!c && (b.x >= c.x + c.w - 0.5 || b.x + b.w <= c.x + 0.5 || b.y >= c.y + c.h - 0.5 || b.y + b.h <= c.y + 0.5);
    };
    let run: { ch: string; r: Rect; upright: boolean }[] = [];
    const flush = () => {
      if (!run.length) return;
      const chars = run;
      run = [];
      const u = {
        x: Math.min(...chars.map((c) => c.r.x)),
        y: Math.min(...chars.map((c) => c.r.y)),
        w: 0,
        h: 0,
      };
      u.w = Math.max(...chars.map((c) => c.r.x + c.r.w)) - u.x;
      u.h = Math.max(...chars.map((c) => c.r.y + c.r.h)) - u.y;
      if (outside(u)) return;
      const word = transformText(chars.map((c) => c.ch).join(""), info.transform);
      if (chars[0]!.upright) {
        const box = { x: u.x + (u.w - em) / 2, y: u.y + (u.h - em) / 2, w: em, h: em };
        const ascent = em * 0.88;
        emitTextShadows(el, word, box, ascent, alpha);
        const raster = rasterFor(word, s, box, ascent);
        prims.push({ type: "text", text: word, ...box, baseline: box.y + ascent, style: info, alpha, ...(raster ? { raster } : {}) });
      } else {
        // Laid out horizontally at the column's top-left, then turned into the column.
        const flat = { x: u.x, y: u.y, w: u.h, h: u.w };
        const matrix: Matrix2D = anticlockwise
          ? [0, -1, 1, 0, u.x - u.y, u.y + u.h + u.x]
          : [0, 1, -1, 0, u.x + u.w + u.y, u.y - u.x];
        prims.push({ type: "transform-start", ...flat, matrix });
        emitTextShadows(el, word, flat, info.ascent, alpha);
        const raster = rasterFor(word, s, flat, info.ascent);
        prims.push({ type: "text", text: word, ...flat, baseline: flat.y + info.ascent, style: info, alpha, ...(raster ? { raster } : {}) });
        prims.push({ type: "transform-end" });
      }
      placed(u.y, u.y + u.h);
    };
    let i = 0;
    for (const ch of text) {
      const at = i;
      i += ch.length;
      if (/\s/.test(ch)) {
        flush();
        continue;
      }
      range.setStart(node, at);
      range.setEnd(node, at + ch.length);
      const r = range.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const box = rel(r);
      const upright = allUpright || (!allSideways && UPRIGHT.test(ch));
      const last = run[run.length - 1];
      // A new piece for each upright character, a change of orientation, or a new column.
      const backwards = anticlockwise ? box.y > last?.r.y! + 0.5 : box.y < last?.r.y! - 0.5;
      if (last && (upright || last.upright || Math.abs(last.r.x - box.x) > Math.max(2, box.w / 2) || backwards)) flush();
      run.push({ ch, r: box, upright });
    }
    flush();
  }

  function emitText(node: Text, el: Element, alpha: number): void {
    const info = textStyle(el);
    if (!info.visible) return;
    const elStyle = win.getComputedStyle(el);
    if (/^(vertical|sideways)/.test(elStyle.writingMode)) {
      emitVerticalText(node, el, alpha, info, elStyle);
      return;
    }
    const text = node.textContent ?? "";
    const range = doc.createRange();
    const wordRegex = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = wordRegex.exec(text))) {
      const word = m[0];
      range.setStart(node, m.index);
      range.setEnd(node, m.index + word.length);
      const r = range.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.width < 0.01) {
        // A word with no width is truncated away (WebKit, after a text-overflow ellipsis).
        const clip = clipStack[clipStack.length - 1];
        if (clip?.ellipsis && !clip.ellipsisDone) {
          clip.ellipsisDone = true;
          appendEllipsis(el, clip);
        }
        continue;
      }

      // A word wrapped across lines (at a hyphen, say) has one bounding box
      // spanning both. Measure it character by character and draw one fragment
      // per line, each at its own position.
      let pieces: Fragment[] = [
        {
          text: word,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
        },
      ];
      const lineRects = Array.from(range.getClientRects()).filter(
        (c) => c.width > 0 || c.height > 0,
      );
      const wrapped =
        lineRects.length > 1 &&
        r.height > Math.min(...lineRects.map((c) => c.height)) * 1.5;
      if (wrapped) {
        const chars: CharBox[] = [];
        const charRange = doc.createRange();
        for (let i = 0; i < word.length; i++) {
          charRange.setStart(node, m.index + i);
          charRange.setEnd(node, m.index + i + 1);
          const c = charRange.getBoundingClientRect();
          chars.push({
            ch: word[i]!,
            left: c.left,
            right: c.right,
            top: c.top,
            bottom: c.bottom,
          });
        }
        const split = splitFragmentsByLine(chars);
        if (split.length > 1) pieces = split;
      }

      for (const piece of pieces) {
        const box = rel({
          left: piece.left,
          top: piece.top,
          width: piece.right - piece.left,
          height: piece.bottom - piece.top,
        });
        let text = transformText(piece.text, info.transform);
        const clip = clipStack[clipStack.length - 1];
        if (clip) {
          // Clipped out of sight: not drawn, and not left behind as invisible, selectable text.
          if (box.x >= clip.x + clip.w - 0.5 || box.x + box.w <= clip.x + 0.5 || box.y >= clip.y + clip.h - 0.5 || box.y + box.h <= clip.y + 0.5) continue;
          // text-overflow: ellipsis: the word crossing the edge is cut and ends in "…".
          if (clip.ellipsis && box.x + box.w > clip.x + clip.w + 0.5) {
            if (clip.ellipsisDone) continue;
            clip.ellipsisDone = true;
            const cut = cutForEllipsis(node, m.index, piece.text, clip.x + clip.w, info);
            if (cut === null) continue;
            text = transformText(cut.text, info.transform) + "\u2026";
            box.w = cut.width;
          }
        }
        emitTextShadows(el, text, box, info.ascent, alpha);
        const raster = rasterFor(text, elStyle, box, info.ascent);
        const tag = textTag(el);
        prims.push({
          type: "text",
          text,
          ...box,
          baseline: box.y + info.ascent,
          style: info,
          alpha,
          ...(raster ? { raster } : {}),
          ...(tag !== undefined ? { tag } : {}),
        });
        placed(box.y, box.y + box.h);
        wordOf(el, box.y, box.h);
      }
    }
  }

  async function loadImage(src: string): Promise<HTMLImageElement> {
    const img = new win.Image();
    img.crossOrigin = "anonymous";
    img.src = src;
    try {
      await img.decode();
    } catch {
      /* decode() rejects for some valid cross-origin images; fall through to the size check */
    }
    return img;
  }

  function radiiOf(style: CSSStyleDeclaration, box: Rect): Radii {
    return resolveRadii(
      [
        css(style, "border-top-left-radius"),
        css(style, "border-top-right-radius"),
        css(style, "border-bottom-right-radius"),
        css(style, "border-bottom-left-radius"),
      ],
      box.w,
      box.h,
    );
  }

  function parsePosition(value: string | undefined): { x: number; y: number } {
    const parts = String(value || "")
      .trim()
      .split(/\s+/);
    const one = (p: string | undefined, fallback: number): number => {
      if (p === undefined) return fallback;
      if (p === "left" || p === "top") return 0;
      if (p === "right" || p === "bottom") return 1;
      if (p === "center") return 0.5;
      if (p.endsWith("%")) return parseFloat(p) / 100;
      return fallback;
    };
    return { x: one(parts[0], 0.5), y: one(parts[1], 0.5) };
  }

  async function emitBackgroundLayers(
    style: CSSStyleDeclaration,
    box: Rect,
    radii: Radii,
    alpha: number,
  ): Promise<void> {
    const layers = splitTopLevel(css(style, "background-image") || "none");
    const sizes = splitTopLevel(css(style, "background-size") || "auto");
    const positions = splitTopLevel(
      css(style, "background-position") || "0% 0%",
    );

    // CSS lists the TOP layer first; paint bottom-up.
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      if (!layer || layer === "none") continue;

      const grad = parseGradient(layer);
      if (grad) {
        if (layer.startsWith("repeating-"))
          noteOnce(
            "repeating",
            "repeating gradients are drawn as plain gradients",
          );
        if (grad.kind !== "linear")
          noteOnce(
            grad.kind,
            `${grad.kind} gradients are approximated by a centred ellipse`,
          );
        const axis =
          grad.kind === "linear"
            ? gradientAxis(box.w, box.h, {
                angleDeg: grad.angleDeg ?? 180,
                corner: grad.corner,
              })
            : null;
        const stops = resolveStops(
          grad.stops,
          axis ? axis.length : Math.hypot(box.w, box.h) / 2,
        );
        const translucent = stops.some((s) => s.color.a < 0.999);

        // A gradient that only fades one colour in or out is drawn as a few flat translucent vector
        // bands: a bitmap with a soft mask per card makes long PDFs stutter in a viewer.
        const flat = translucent ? alphaOnlyBands(stops) : null;
        // A tint under about 3% opacity is invisible; skip it rather than make the viewer draw it.
        if (flat && flat.maxAlpha < 0.03) continue;
        if (
          flat &&
          grad.kind !== "conic" &&
          (flat.maxAlpha <= 0.12 || flat.bands.length <= 4)
        ) {
          prims.push({
            type: "alpha-gradient",
            ...box,
            radii,
            alpha,
            color: flat.color,
            shape: grad.kind === "linear" ? "linear" : "radial",
            axis: axis
              ? {
                  x0: box.x + axis.x0,
                  y0: box.y + axis.y0,
                  x1: box.x + axis.x1,
                  y1: box.y + axis.y1,
                }
              : { x0: 0, y0: 0, x1: 0, y1: 0 },
            bands: flat.bands,
          });
          continue;
        }

        if (axis && !translucent) {
          prims.push({
            type: "gradient",
            ...box,
            radii,
            alpha,
            axis: {
              x0: box.x + axis.x0,
              y0: box.y + axis.y0,
              x1: box.x + axis.x1,
              y1: box.y + axis.y1,
            },
            stops: stops.map((s) => ({ pos: s.pos, color: s.color })),
          });
        } else {
          // Alpha (or a non-linear shape) cannot be a PDF axial shading, so draw
          // the gradient to a canvas with exactly CSS semantics and embed that.
          // A smooth gradient needs only a few hundred pixels (the viewer smooths it up), and a
          // large transparent bitmap is the costliest thing a PDF viewer has to draw. A gradient
          // with a hard colour edge keeps more resolution so the edge stays sharp.
          const hardEdge = stops.some(
            (st, i) => i > 0 && Math.abs(st.pos - stops[i - 1]!.pos) < 0.002,
          );
          const cap = hardEdge ? 1000 : 320;
          const scale = Math.min(2, cap / Math.max(box.w, box.h, 1));
          const cw = Math.max(1, Math.round(box.w * scale));
          const ch = Math.max(1, Math.round(box.h * scale));
          const canvas = doc.createElement("canvas");
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext("2d")!;
          const g = axis
            ? ctx.createLinearGradient(
                axis.x0 * scale,
                axis.y0 * scale,
                axis.x1 * scale,
                axis.y1 * scale,
              )
            : ctx.createRadialGradient(
                cw / 2,
                ch / 2,
                0,
                cw / 2,
                ch / 2,
                Math.hypot(cw / 2, ch / 2),
              );
          for (const s of stops) {
            const c = s.color;
            g.addColorStop(
              Math.min(1, Math.max(0, s.pos)),
              `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${c.a})`,
            );
          }
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, cw, ch);
          try {
            prims.push({
              type: "image",
              ...box,
              radii,
              alpha,
              bytes: await canvasToPng(canvas),
              fit: "fill",
              smooth: true,
            });
          } catch (err) {
            noteOnce(
              "gradient-raster",
              `could not rasterise a gradient: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        continue;
      }

      const url = layer.match(/^url\((['"]?)(.*?)\1\)$/);
      if (url) {
        const img = await loadImage(url[2]!);
        if (!img.naturalWidth) {
          noteOnce(`bg:${url[2]}`, `could not load background image ${url[2]}`);
          continue;
        }
        const size = (sizes[i % sizes.length] || "auto").trim();
        const pos = parsePosition(positions[i % positions.length]);
        const fit =
          size === "cover"
            ? "cover"
            : size === "contain"
              ? "contain"
              : size === "100% 100%"
                ? "fill"
                : "cover";
        prims.push({
          type: "image",
          ...box,
          radii,
          alpha,
          src: img.currentSrc || img.src,
          naturalW: img.naturalWidth,
          naturalH: img.naturalHeight,
          fit,
          posX: pos.x,
          posY: pos.y,
        });
        continue;
      }

      noteOnce(
        "bg-layer",
        `unsupported background layer: ${layer.slice(0, 60)}`,
      );
    }
  }

  function emitBorder(
    style: CSSStyleDeclaration,
    box: Rect,
    radii: Radii,
    alpha: number,
  ): void {
    const sides = (["top", "right", "bottom", "left"] as const).map((side) => {
      const w = parseFloat(css(style, `border-${side}-width`)) || 0;
      const kind = css(style, `border-${side}-style`);
      const color = parseCssColor(css(style, `border-${side}-color`));
      return { w: kind === "none" || kind === "hidden" ? 0 : w, kind, color };
    });
    if (sides.every((s) => s.w === 0 || s.color.a === 0)) return;
    prims.push({ type: "border", ...box, radii, alpha, sides });
  }

  async function emitDecoration(
    style: CSSStyleDeclaration,
    box: Rect,
    alpha: number,
  ): Promise<Radii> {
    const radii = radiiOf(style, box);
    emitShadows(style, box, radii, alpha);
    // background-clip: text paints the background only inside the glyphs: the text gets its colour
    // (see clippedGradientColor) and the box gets no background.
    const clipText = /text/.test(css(style, "background-clip") || css(style, "-webkit-background-clip") || "");
    if (!clipText) {
      const bg = parseCssColor(css(style, "background-color"));
      if (bg.a > 0) prims.push({ type: "rect", ...box, radii, color: bg, alpha });
      await emitBackgroundLayers(style, box, radii, alpha);
    }
    emitBorder(style, box, radii, alpha);
    return radii;
  }

  /**
   * Outer box-shadows, painted under the element (CSS paints the first shadow on top). A shadow with no
   * blur is a crisp shape (rings and hard shadows). A blurred one is a few stacked translucent shapes
   * that imitate the gaussian falloff: still vector, so a long document stays smooth to scroll in a
   * PDF viewer (a bitmap per card is what makes viewers stutter).
   */
  function emitShadows(
    style: CSSStyleDeclaration,
    box: Rect,
    radii: Radii,
    alpha: number,
  ): void {
    const shadows = parseBoxShadows(css(style, "box-shadow"));
    if (!shadows.length) return;
    for (let i = shadows.length - 1; i >= 0; i--) {
      const sh = shadows[i]!;
      if (sh.inset) {
        noteOnce("inset-shadow", "inset box-shadows are not drawn");
        continue;
      }
      if (sh.color.a <= 0.001) continue;
      // A hairline shadow (`0 1px 2px` at a few percent) is below what any screen or printer shows,
      // yet costs the viewer several fills per card. Leave it out.
      if (sh.color.a <= 0.06 && sh.blur <= 4 && sh.spread <= 0) continue;
      if (box.w + sh.spread * 2 <= 0 || box.h + sh.spread * 2 <= 0) continue;

      if (sh.blur < 0.5 && sh.dx === 0 && sh.dy === 0 && sh.spread > 0) {
        // A ring: only the band around the box, so a translucent box is not tinted.
        const side = { w: sh.spread, kind: "solid", color: sh.color };
        prims.push({
          type: "border",
          x: box.x - sh.spread,
          y: box.y - sh.spread,
          w: box.w + sh.spread * 2,
          h: box.h + sh.spread * 2,
          radii: growRadii(radii, sh.spread),
          alpha,
          sides: [side, side, side, side],
        });
        continue;
      }

      prims.push({
        type: "shadow",
        ...box,
        radii,
        dx: sh.dx,
        dy: sh.dy,
        layers: shadowLayers(sh.blur, 1).map((l) => ({
          grow: sh.spread + l.grow,
          alpha: l.alpha,
        })),
        color: { ...sh.color, a: 1 },
        alpha: alpha * sh.color.a,
        cutout: parseCssColor(css(style, "background-color")).a < 0.98,
      });
    }
  }

  function emitImage(
    el: HTMLImageElement,
    style: CSSStyleDeclaration,
    box: Rect,
    alpha: number,
  ): void {
    const src = el.currentSrc || el.src;
    if (!src || !el.naturalWidth) {
      noteOnce(
        `img:${src}`,
        `skipped an image that did not load: ${String(src).slice(0, 80)}`,
      );
      return;
    }
    const pos = parsePosition(css(style, "object-position"));
    const figure = imageTag(el);
    prims.push({
      type: "image",
      ...box,
      radii: radiiOf(style, box),
      alpha,
      src,
      naturalW: el.naturalWidth,
      naturalH: el.naturalHeight,
      fit: css(style, "object-fit") || "fill",
      posX: pos.x,
      posY: pos.y,
      ...(figure !== undefined ? { tag: figure } : {}),
    });
    placed(box.y, box.y + box.h);
  }

  const SVG_SKIP = new Set([
    "defs",
    "title",
    "desc",
    "metadata",
    "style",
    "script",
  ]);
  // Things a vector conversion does not handle; an <svg> using any of them is drawn as a picture instead.
  const SVG_UNSUPPORTED = new Set([
    "use",
    "image",
    "text",
    "tspan",
    "textpath",
    "foreignobject",
    "symbol",
    "switch",
    "pattern",
    "marker",
    "lineargradient",
    "radialgradient",
    "mask",
    "clippath",
    "filter",
  ]);
  const MAX_SHAPES = 600;

  const compose = (p: Matrix, c: Matrix): Matrix => [
    p[0] * c[0] + p[2] * c[1],
    p[1] * c[0] + p[3] * c[1],
    p[0] * c[2] + p[2] * c[3],
    p[1] * c[2] + p[3] * c[3],
    p[0] * c[4] + p[2] * c[5] + p[4],
    p[1] * c[4] + p[3] * c[5] + p[5],
  ];

  function shapePath(el: Element): string | null {
    const num = (name: string) => parseFloat(el.getAttribute(name) ?? "0") || 0;
    switch (el.localName.toLowerCase()) {
      case "path":
        return el.getAttribute("d");
      case "circle": {
        const cx = num("cx"),
          cy = num("cy"),
          r = num("r");
        return r > 0
          ? `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`
          : null;
      }
      case "ellipse": {
        const cx = num("cx"),
          cy = num("cy"),
          rx = num("rx"),
          ry = num("ry");
        return rx > 0 && ry > 0
          ? `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`
          : null;
      }
      case "rect": {
        const x = num("x"),
          y = num("y"),
          w = num("width"),
          h = num("height");
        if (w <= 0 || h <= 0) return null;
        let rx = el.hasAttribute("rx") ? num("rx") : num("ry");
        let ry = el.hasAttribute("ry") ? num("ry") : rx;
        rx = Math.min(rx, w / 2);
        ry = Math.min(ry, h / 2);
        if (!rx || !ry) return `M${x} ${y}h${w}v${h}h${-w}z`;
        return `M${x + rx} ${y}h${w - 2 * rx}a${rx} ${ry} 0 0 1 ${rx} ${ry}v${h - 2 * ry}a${rx} ${ry} 0 0 1 ${-rx} ${ry}h${-(w - 2 * rx)}a${rx} ${ry} 0 0 1 ${-rx} ${-ry}v${-(h - 2 * ry)}a${rx} ${ry} 0 0 1 ${rx} ${-ry}z`;
      }
      case "line":
        return `M${num("x1")} ${num("y1")}L${num("x2")} ${num("y2")}`;
      case "polyline":
      case "polygon": {
        const pts = (el.getAttribute("points") ?? "")
          .trim()
          .split(/[\s,]+/)
          .map(Number);
        if (pts.length < 4 || pts.some((n) => !Number.isFinite(n))) return null;
        let d = `M${pts[0]} ${pts[1]}`;
        for (let i = 2; i + 1 < pts.length; i += 2)
          d += `L${pts[i]} ${pts[i + 1]}`;
        return el.localName.toLowerCase() === "polygon" ? `${d}z` : d;
      }
      default:
        return null;
    }
  }

  /** Converts an inline <svg> to vector shapes, or returns null when it uses something unsupported. */
  function buildVector(
    svg: Element,
    box: Rect,
    alpha: number,
  ): VectorPrim | null {
    const shapes: VectorShape[] = [];
    let ok = true;

    const walk = (node: Element, parent: Matrix, parentOpacity: number) => {
      for (const child of Array.from(node.children)) {
        if (!ok) return;
        const tag = child.localName.toLowerCase();
        if (SVG_SKIP.has(tag)) continue;
        if (SVG_UNSUPPORTED.has(tag)) {
          ok = false;
          return;
        }
        const clipAttr = child.getAttribute("clip-path");
        const maskAttr = child.getAttribute("mask");
        const filterAttr = child.getAttribute("filter");
        if (
          (clipAttr && clipAttr !== "none") ||
          (maskAttr && maskAttr !== "none") ||
          (filterAttr && filterAttr !== "none")
        ) {
          ok = false;
          return;
        }

        const cs = win.getComputedStyle(child);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const opacity = parentOpacity * (parseFloat(cs.opacity) || 0);
        if (opacity <= 0.001) continue;

        let matrix = parent;
        const list = (child as SVGGraphicsElement).transform?.baseVal;
        if (list && list.numberOfItems > 0) {
          const m = list.consolidate()?.matrix;
          if (m) matrix = compose(parent, [m.a, m.b, m.c, m.d, m.e, m.f]);
        }

        if (tag === "g" || tag === "a") {
          walk(child, matrix, opacity);
          continue;
        }

        const d = shapePath(child);
        if (d === null) {
          if (
            [
              "path",
              "circle",
              "ellipse",
              "rect",
              "line",
              "polyline",
              "polygon",
            ].includes(tag)
          )
            continue; // empty shape
          ok = false; // an element this converter does not know
          return;
        }

        if (cs.fill.startsWith("url(") || cs.stroke.startsWith("url(")) {
          ok = false;
          return;
        }
        const fill = cs.fill === "none" ? null : parseCssColor(cs.fill);
        const strokeColor =
          cs.stroke === "none" ? null : parseCssColor(cs.stroke);
        const strokeWidth = parseFloat(cs.strokeWidth) || 0;
        const stroke = strokeColor && strokeWidth > 0 ? strokeColor : null;
        if (!fill && !stroke) continue;

        let segments;
        try {
          segments = parseSvgPath(d);
        } catch {
          ok = false;
          return;
        }
        if (!segments.length) continue;

        const fillOpacity = (parseFloat(cs.fillOpacity) || 0) * (fill?.a ?? 1);
        const strokeOpacity =
          (parseFloat(cs.strokeOpacity) || 0) * (stroke?.a ?? 1);
        const dash =
          cs.strokeDasharray && cs.strokeDasharray !== "none"
            ? cs.strokeDasharray
                .split(/[\s,]+/)
                .map(parseFloat)
                .filter((n) => Number.isFinite(n))
            : [];
        shapes.push({
          segments,
          matrix,
          fill: fill ? { r: fill.r, g: fill.g, b: fill.b, a: 1 } : null,
          stroke: stroke
            ? { r: stroke.r, g: stroke.g, b: stroke.b, a: 1 }
            : null,
          strokeWidth,
          cap:
            cs.strokeLinecap === "round"
              ? "round"
              : cs.strokeLinecap === "square"
                ? "square"
                : "butt",
          join:
            cs.strokeLinejoin === "round"
              ? "round"
              : cs.strokeLinejoin === "bevel"
                ? "bevel"
                : "miter",
          evenOdd: cs.fillRule === "evenodd",
          dash: dash.length ? dash : null,
          opacity: opacity * (fill ? fillOpacity : strokeOpacity),
        });
        if (shapes.length > MAX_SHAPES) {
          ok = false;
          return;
        }
      }
    };

    walk(svg, [1, 0, 0, 1, 0, 0], 1);
    if (!ok || !shapes.length) return null;

    // SVG user space -> the element's box (viewBox scaling, centred unless preserveAspectRatio="none").
    const vb = (svg as SVGSVGElement).viewBox?.baseVal;
    const vbX = vb && vb.width > 0 ? vb.x : 0;
    const vbY = vb && vb.height > 0 ? vb.y : 0;
    const vbW = vb && vb.width > 0 ? vb.width : box.w;
    const vbH = vb && vb.height > 0 ? vb.height : box.h;
    const stretch = (svg.getAttribute("preserveAspectRatio") ?? "")
      .trim()
      .startsWith("none");
    const sx = stretch ? box.w / vbW : Math.min(box.w / vbW, box.h / vbH);
    const sy = stretch ? box.h / vbH : sx;
    const offX = stretch ? 0 : (box.w - vbW * sx) / 2;
    const offY = stretch ? 0 : (box.h - vbH * sy) / 2;

    return {
      type: "vector",
      ...box,
      alpha,
      userToPx: {
        sx,
        sy,
        tx: box.x + offX - vbX * sx,
        ty: box.y + offY - vbY * sy,
      },
      shapes,
    };
  }

  async function emitSvg(
    el: Element,
    style: CSSStyleDeclaration,
    box: Rect,
    alpha: number,
  ): Promise<void> {
    if (box.w < 1 || box.h < 1) return;

    const vector = buildVector(el, box, alpha);
    if (vector) {
      prims.push(vector);
      placed(box.y, box.y + box.h);
      return;
    }

    // Anything the vector conversion does not handle (gradients, masks, text, <use>) is drawn as a picture.
    noteOnce(
      "svg-raster",
      "some SVGs use features that cannot be drawn as vectors, so they were embedded as pictures",
    );
    try {
      const clone = el.cloneNode(true) as SVGElement;
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      clone.setAttribute("width", String(box.w));
      clone.setAttribute("height", String(box.h));
      clone.style.color = style.color;
      // Serialised on its own, the SVG would lose the page's inherited font.
      for (const prop of ["font-family", "font-size", "font-weight", "font-style"])
        if (!clone.style.getPropertyValue(prop)) clone.style.setProperty(prop, style.getPropertyValue(prop));
      clone.removeAttribute("class");
      const markup = new win.XMLSerializer().serializeToString(clone);
      const img = new win.Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
      await img.decode();
      const scale = Math.max(1, Math.min(3, 1000 / Math.max(box.w, box.h, 1)));
      const canvas = doc.createElement("canvas");
      canvas.width = Math.max(1, Math.round(box.w * scale));
      canvas.height = Math.max(1, Math.round(box.h * scale));
      canvas
        .getContext("2d")!
        .drawImage(img, 0, 0, canvas.width, canvas.height);
      prims.push({
        type: "image",
        ...box,
        radii: null,
        alpha,
        bytes: await canvasToPng(canvas),
        fit: "fill",
      });
      placed(box.y, box.y + box.h);
    } catch (err) {
      noteOnce(
        "svg",
        `could not draw an inline SVG: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Clickable links: every line box of an <a> becomes a link rectangle, so a link
  // that wraps over two lines is two hit areas, not one box over empty space.
  // An <img> inside an <a> links its own box.
  const linkedEls = new WeakSet<Element>();
  function emitLink(
    anchor: Element | null,
    source: Element,
    alpha: number,
  ): void {
    if (!anchor || linkedEls.has(source)) return;
    const raw = anchor.getAttribute("href") || "";
    if (raw.startsWith("#") && raw.length > 1) {
      // A link to a place in the document: it jumps to that element's page.
      const id = decodeURIComponent(raw.slice(1));
      const target = doc.getElementById(id);
      if (!target || !root.contains(target)) return;
      linkedEls.add(source);
      const rects =
        source === anchor && source.tagName.toLowerCase() === "a"
          ? Array.from(anchor.getClientRects())
          : [source.getBoundingClientRect()];
      for (const r of rects) {
        if (r.width < 1 || r.height < 1) continue;
        prims.push({ type: "link", ...rel(r), href: raw, dest: id, alpha });
      }
      return;
    }
    if (!raw || raw.startsWith("#") || /^\s*javascript:/i.test(raw)) return;
    let href: string;
    try {
      href = new URL(raw, anchor.ownerDocument.baseURI).href;
    } catch {
      return;
    }
    if (!/^(https?:|mailto:|tel:)/i.test(href)) return;
    linkedEls.add(source);
    const rects =
      source === anchor && source.tagName.toLowerCase() === "a"
        ? Array.from(anchor.getClientRects())
        : [source.getBoundingClientRect()];
    for (const r of rects) {
      if (r.width < 1 || r.height < 1) continue;
      prims.push({ type: "link", ...rel(r), href, alpha });
    }
  }

  /**
   * Opens the element's `transform` and `clip-path` scopes and returns what closes them. The browser
   * reports rectangles AFTER a transform, so the transform is switched off while the element and
   * its contents are measured (layout is unaffected by it) and drawn through a matrix instead.
   */
  function openEffects(el: Element, style: CSSStyleDeclaration): () => void {
    const closers: (() => void)[] = [];

    const transform = css(style, "transform");
    if (transform && transform !== "none") {
      const m = parseTransformMatrix(transform);
      if (!m) {
        noteOnce("transform", "a CSS transform could not be read and was skipped");
      } else {
        const originBox = el.getBoundingClientRect();
        const style0 = el as HTMLElement;
        const origin = parseTransformOrigin(
          css(style, "transform-origin"),
          // The pre-transform box size is what percentages and the default origin refer to.
          style0.offsetWidth || originBox.width,
          style0.offsetHeight || originBox.height,
        );
        const prevValue = style0.style?.getPropertyValue("transform") ?? "";
        const prevPriority = style0.style?.getPropertyPriority("transform") ?? "";
        style0.style?.setProperty("transform", "none", "important");
        const plain = rel(el.getBoundingClientRect());
        const matrix = matrixAbout(m, plain.x + origin.x, plain.y + origin.y);
        prims.push({ type: "transform-start", ...plain, matrix });
        const outer = transformStack[transformStack.length - 1];
        transformStack.push({ m: outer ? multiplyMatrix(outer.m, matrix) : matrix, x0: plain.x, x1: plain.x + plain.w });
        closers.push(() => {
          transformStack.pop();
          prims.push({ type: "transform-end" });
          if (prevValue) style0.style.setProperty("transform", prevValue, prevPriority);
          else style0.style.removeProperty("transform");
        });
      }
    }

    const clipPath = css(style, "clip-path");
    if (clipPath && clipPath !== "none") {
      const b = rel(el.getBoundingClientRect());
      const shape = parseClipPath(clipPath, b.w, b.h);
      if (!shape) {
        noteOnce(
          "clip-path",
          `clip-path "${clipPath.slice(0, 40)}" is not supported and was not applied`,
        );
      } else {
        prims.push({
          type: "shape-clip-start",
          ...b,
          segments: shape.segments.map((seg) =>
            seg.op === "M" || seg.op === "L"
              ? { ...seg, x: seg.x + b.x, y: seg.y + b.y }
              : seg.op === "C"
                ? {
                    ...seg,
                    x1: seg.x1 + b.x,
                    y1: seg.y1 + b.y,
                    x2: seg.x2 + b.x,
                    y2: seg.y2 + b.y,
                    x: seg.x + b.x,
                    y: seg.y + b.y,
                  }
                : seg,
          ),
          evenOdd: shape.evenOdd,
        });
        closers.push(() => prims.push({ type: "shape-clip-end" }));
      }
    }

    return () => {
      for (let i = closers.length - 1; i >= 0; i--) closers[i]!();
    };
  }


  // ---- Things the browser paints that are not in the DOM as text ----------------------------

  const px = (v: string) => parseFloat(v) || 0;
  /** The element's content box (inside its border and padding), relative to the root. */
  function contentBox(style: CSSStyleDeclaration, box: Rect): Rect {
    const l = px(style.borderLeftWidth) + px(style.paddingLeft);
    const t = px(style.borderTopWidth) + px(style.paddingTop);
    const r = px(style.borderRightWidth) + px(style.paddingRight);
    const b = px(style.borderBottomWidth) + px(style.paddingBottom);
    return { x: box.x + l, y: box.y + t, w: Math.max(0, box.w - l - r), h: Math.max(0, box.h - t - b) };
  }

  const vectorOf = (shapes: VectorShape[], box: Rect, alpha: number): VectorPrim => ({
    type: "vector",
    ...box,
    alpha,
    userToPx: { sx: 1, sy: 1, tx: 0, ty: 0 },
    shapes,
  });
  const shape = (segments: PathSegment[], fill: VectorShape["fill"], stroke: VectorShape["stroke"] = null, strokeWidth = 0): VectorShape => ({
    segments,
    matrix: [1, 0, 0, 1, 0, 0],
    fill,
    stroke,
    strokeWidth,
    cap: "round",
    join: "round",
    evenOdd: false,
    dash: null,
    opacity: 1,
  });
  /** An ellipse filling a box, as four Bezier arcs. */
  function ellipse(b: Rect): PathSegment[] {
    const k = 0.5523;
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2, rx = b.w / 2, ry = b.h / 2;
    return [
      { op: "M", x: cx + rx, y: cy },
      { op: "C", x1: cx + rx, y1: cy + k * ry, x2: cx + k * rx, y2: cy + ry, x: cx, y: cy + ry },
      { op: "C", x1: cx - k * rx, y1: cy + ry, x2: cx - rx, y2: cy + k * ry, x: cx - rx, y: cy },
      { op: "C", x1: cx - rx, y1: cy - k * ry, x2: cx - k * rx, y2: cy - ry, x: cx, y: cy - ry },
      { op: "C", x1: cx + k * rx, y1: cy - ry, x2: cx + rx, y2: cy - k * ry, x: cx + rx, y: cy },
      { op: "Z" } as PathSegment,
    ];
  }
  const polygon = (points: [number, number][]): PathSegment[] => [
    ...points.map(([x, y], i) => ({ op: i ? "L" : "M", x, y }) as PathSegment),
    { op: "Z" } as PathSegment,
  ];

  /** The first line of text inside an element: where it starts and where its baseline is. */
  function firstLine(el: Element): { left: number; right: number; top: number; baseline: number } | null {
    const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
    const range = doc.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent ?? "";
      const i = text.search(/\S/);
      if (i < 0) continue;
      const parent = n.parentElement;
      if (!parent || win.getComputedStyle(parent).display === "none") continue;
      range.setStart(n, i);
      range.setEnd(n, i + 1);
      const r = range.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      const box = rel(r);
      return { left: box.x, right: box.x + box.w, top: box.y, baseline: box.y + ascentOf(win.getComputedStyle(parent)) };
    }
    return null;
  }

  let markerCtx: CanvasRenderingContext2D | null = null;
  function measureIn(style: CSSStyleDeclaration, text: string) {
    markerCtx ||= doc.createElement("canvas").getContext("2d");
    if (!markerCtx) return null;
    markerCtx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return markerCtx.measureText(text);
  }

  /** A list item's bullet or number (its ::marker), placed before its first line. */
  function emitMarker(el: Element, style: CSSStyleDeclaration, box: Rect, alpha: number): void {
    const mStyle = win.getComputedStyle(el, "::marker");
    const isItem = (c: unknown) => win.getComputedStyle(c as Element).display === "list-item";
    let type = style.listStyleType;
    if (el.tagName === "SUMMARY") type = (el.parentElement as HTMLDetailsElement | null)?.open ? "disclosure-open" : "disclosure-closed";
    if (style.listStyleImage && style.listStyleImage !== "none") return; // an image marker: not drawn
    const marker = markerFor(type, ordinalOf(el as never, isItem), mStyle.content || "normal");
    if (!marker) return;
    const line = firstLine(el);
    const rtl = style.direction === "rtl";
    const size = px(mStyle.fontSize) || px(style.fontSize);
    const baseline = line ? line.baseline : contentBox(style, box).y + ascentOf(mStyle);
    const edge = line ? (rtl ? line.right : line.left) : rtl ? contentBox(style, box).x + contentBox(style, box).w : contentBox(style, box).x;
    const color = parseCssColor(mStyle.color || style.color);
    if (marker.kind === "shape") {
      // Sized and placed the way Blink paints symbol markers (measured against Chrome):
      // a square of (2/3 ascent + 1) / 2 px, its top half an ascent below the line's top,
      // 7 + ascent/3 px before the text.
      const ascent = Math.round(measureIn(mStyle, "Hxg")?.fontBoundingBoxAscent ?? size * 0.9);
      const top = (line ? line.baseline - ascentOf(win.getComputedStyle(el)) : baseline - ascent);
      const lineTop = line ? line.top : top;
      const bw = Math.floor((ascent * 2) / 3 + 1) / 2 | 0;
      let b: Rect;
      if (marker.shape === "disc" || marker.shape === "circle" || marker.shape === "square") {
        const gap = 7 + Math.floor(ascent / 3);
        const x = rtl ? edge + gap : edge - gap - bw;
        b = { x, y: lineTop + Math.round(ascent / 2), w: bw, h: bw };
      } else {
        // Disclosure triangles (<summary>): about 0.5em, centred on the x-height, one space before the text.
        const d = size * 0.5;
        const x = rtl ? edge + size * 0.3 : edge - size * 0.3 - d;
        b = { x, y: lineTop + ascent - size * 0.55, w: d, h: d };
      }
      const c = { ...color };
      const segs =
        marker.shape === "disc" || marker.shape === "circle"
          ? ellipse(b)
          : marker.shape === "square"
            ? polygon([[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]])
            : marker.shape === "disclosure-open"
              ? polygon([[b.x, b.y + b.h * 0.2], [b.x + b.w, b.y + b.h * 0.2], [b.x + b.w / 2, b.y + b.h * 0.9]])
              : polygon([[b.x + b.w * 0.15, b.y], [b.x + b.w * 0.95, b.y + b.h / 2], [b.x + b.w * 0.15, b.y + b.h]]);
      const sh = marker.shape === "circle" ? shape(segs, null, c, Math.max(0.6, size * 0.06)) : shape(segs, c);
      prims.push(vectorOf([sh], b, alpha));
      return;
    }
    const text = marker.text.replace(/\s+$/, "");
    const full = measureIn(mStyle, marker.text)?.width ?? 0;
    const w = measureIn(mStyle, text)?.width ?? full;
    const info = { ...textStyle(el), ...markerTextStyle(mStyle) };
    const ascent = ascentOf(mStyle);
    const x = rtl ? edge + (full - w) : edge - full;
    const markerBox = { x, y: baseline - ascent, w, h: size * 1.2 };
    const raster = rasterFor(text, mStyle, markerBox, ascent);
    prims.push({ type: "text", text, ...markerBox, baseline, style: info, alpha, ...(raster ? { raster } : {}) });
  }
  function markerTextStyle(s: CSSStyleDeclaration): Partial<TextInfo> {
    const ls = parseFloat(s.letterSpacing);
    return {
      fontSizePt: parseFloat(s.fontSize) * PX_TO_PT,
      bold: Number(s.fontWeight) >= 600 || s.fontWeight === "bold",
      italic: s.fontStyle === "italic",
      fontFamily: s.fontFamily,
      fontWeight: s.fontWeight,
      color: parseCssColor(s.color),
      ascent: ascentOf(s),
      letterSpacingPt: Number.isFinite(ls) ? ls * PX_TO_PT : 0,
      transform: "none",
      underline: false,
    };
  }

  /** A <canvas>: its pixels, as an image in its content box. */
  async function emitCanvas(el: HTMLCanvasElement, style: CSSStyleDeclaration, box: Rect, alpha: number): Promise<void> {
    if (!el.width || !el.height) return;
    try {
      const bytes = await canvasToPng(el);
      const b = contentBox(style, box);
      prims.push({ type: "image", ...b, radii: null, alpha, bytes, fit: style.objectFit || "fill", naturalW: el.width, naturalH: el.height });
      placed(b.y, b.y + b.h);
    } catch (err) {
      noteOnce("canvas", `a <canvas> could not be read (${err instanceof Error ? err.message : String(err)}); a canvas that drew cross-origin images cannot be exported`);
    }
  }

  /**
   * A same-origin frame: its document is measured like the rest and drawn in the frame's box.
   * A frame from another site cannot be read by any script, so it stays blank.
   */
  async function emitFrame(el: HTMLIFrameElement, style: CSSStyleDeclaration, box: Rect): Promise<void> {
    let inner: Document | null = null;
    try {
      inner = el.contentDocument;
    } catch {
      inner = null;
    }
    if (!inner?.documentElement || !inner.body) {
      noteOnce("iframe", "an <iframe> from another site cannot be read by the page and was left blank");
      return;
    }
    const cb = contentBox(style, box);
    const sub = await analyzeLayout(inner.documentElement, options);
    for (const note of sub.notes) noteOnce(note, note);
    prims.push({ type: "clip-start", ...cb, radii: null });
    prims.push({ type: "transform-start", x: 0, y: 0, w: cb.w, h: sub.height, matrix: [1, 0, 0, 1, cb.x, cb.y] });
    transformStack.push({
      m: transformStack.length ? multiplyMatrix(transformStack[transformStack.length - 1]!.m, [1, 0, 0, 1, cb.x, cb.y]) : [1, 0, 0, 1, cb.x, cb.y],
      x0: 0,
      x1: cb.w,
    });
    const links: Prim[] = [];
    for (const p of sub.prims) {
      // Links are placed by their own box, not drawn through a transform: moved here instead.
      if (p.type === "link") links.push({ ...p, x: p.x + cb.x, y: p.y + cb.y });
      else prims.push(p);
    }
    for (const a of sub.avoid) {
      const mapped = band(a.top, a.bottom);
      if (mapped.bottom <= cb.y + cb.h + 0.5) avoid.push({ ...a, ...mapped });
    }
    transformStack.pop();
    prims.push({ type: "transform-end" });
    prims.push({ type: "clip-end" });
    prims.push(...links);
  }

  const TEXT_INPUTS = /^(text|search|email|url|tel|number|password|date|time|datetime-local|month|week|)$/;

  /** What a form control shows: its value (or placeholder), a checkbox's tick, a select's choice. */
  function emitFormControl(el: Element, style: CSSStyleDeclaration, box: Rect, alpha: number): void {
    const tag = el.tagName;
    const native = style.appearance !== "none" && (style as unknown as { webkitAppearance?: string }).webkitAppearance !== "none";
    const accent = style.accentColor && style.accentColor !== "auto" ? parseCssColor(style.accentColor) : { r: 0, g: 0.459, b: 1, a: 1 };
    if (tag === "INPUT") {
      const input = el as HTMLInputElement;
      const type = input.type;
      if ((type === "checkbox" || type === "radio") && native) {
        const d = Math.min(box.w, box.h);
        const b = { x: box.x + (box.w - d) / 2, y: box.y + (box.h - d) / 2, w: d, h: d };
        const grey = { r: 0.46, g: 0.46, b: 0.46, a: 1 };
        const white = { r: 1, g: 1, b: 1, a: 1 };
        const shapes: VectorShape[] = [];
        if (type === "radio") {
          shapes.push(shape(ellipse({ x: b.x + 0.5, y: b.y + 0.5, w: d - 1, h: d - 1 }), white, input.checked ? accent : grey, 1));
          if (input.checked) shapes.push(shape(ellipse({ x: b.x + d * 0.27, y: b.y + d * 0.27, w: d * 0.46, h: d * 0.46 }), accent));
        } else {
          const r = d * 0.18;
          const rounded: PathSegment[] = [
            { op: "M", x: b.x + r, y: b.y + 0.5 }, { op: "L", x: b.x + d - r, y: b.y + 0.5 },
            { op: "C", x1: b.x + d - 0.5, y1: b.y + 0.5, x2: b.x + d - 0.5, y2: b.y + 0.5, x: b.x + d - 0.5, y: b.y + r },
            { op: "L", x: b.x + d - 0.5, y: b.y + d - r },
            { op: "C", x1: b.x + d - 0.5, y1: b.y + d - 0.5, x2: b.x + d - 0.5, y2: b.y + d - 0.5, x: b.x + d - r, y: b.y + d - 0.5 },
            { op: "L", x: b.x + r, y: b.y + d - 0.5 },
            { op: "C", x1: b.x + 0.5, y1: b.y + d - 0.5, x2: b.x + 0.5, y2: b.y + d - 0.5, x: b.x + 0.5, y: b.y + d - r },
            { op: "L", x: b.x + 0.5, y: b.y + r },
            { op: "C", x1: b.x + 0.5, y1: b.y + 0.5, x2: b.x + 0.5, y2: b.y + 0.5, x: b.x + r, y: b.y + 0.5 },
            { op: "Z" } as PathSegment,
          ];
          if (input.checked || input.indeterminate) {
            shapes.push(shape(rounded, accent));
            shapes.push(
              input.indeterminate
                ? shape([{ op: "M", x: b.x + d * 0.25, y: b.y + d / 2 }, { op: "L", x: b.x + d * 0.75, y: b.y + d / 2 }], null, white, d * 0.14)
                : shape(
                    [{ op: "M", x: b.x + d * 0.22, y: b.y + d * 0.52 }, { op: "L", x: b.x + d * 0.42, y: b.y + d * 0.72 }, { op: "L", x: b.x + d * 0.78, y: b.y + d * 0.3 }],
                    null, white, d * 0.14,
                  ),
            );
          } else shapes.push(shape(rounded, white, grey, 1));
        }
        prims.push(vectorOf(shapes, b, alpha));
        return;
      }
      if (type === "submit" || type === "button" || type === "reset") {
        mirrorText(el, style, box, input.value || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : ""), alpha, { center: true });
        return;
      }
      if (!TEXT_INPUTS.test(type)) return;
      let value = input.value;
      if (type === "password") value = "•".repeat(value.length);
      else if (value && type === "date" && input.valueAsDate) {
        value = new Intl.DateTimeFormat(doc.documentElement.lang || undefined, { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" }).format(input.valueAsDate);
      }
      if (value) mirrorText(el, style, box, value, alpha, {});
      else if (input.placeholder) mirrorText(el, style, box, input.placeholder, alpha, { placeholder: true });
      return;
    }
    if (tag === "TEXTAREA") {
      const area = el as HTMLTextAreaElement;
      if (area.value) mirrorText(el, style, box, area.value, alpha, { multiline: true });
      else if (area.placeholder) mirrorText(el, style, box, area.placeholder, alpha, { multiline: true, placeholder: true });
      return;
    }
    if (tag === "SELECT") {
      const select = el as HTMLSelectElement;
      const label = select.selectedOptions[0]?.label ?? "";
      const cb = contentBox(style, box);
      let textBox = box;
      if (native && !select.multiple && (select.size || 1) <= 1) {
        // The dropdown arrow, at the right of the content box.
        const a = Math.min(cb.h * 0.5, 10);
        const ax = cb.x + cb.w - a;
        const ay = cb.y + (cb.h - a * 0.5) / 2;
        prims.push(vectorOf([shape([{ op: "M", x: ax, y: ay }, { op: "L", x: ax + a / 2, y: ay + a / 2 }, { op: "L", x: ax + a, y: ay }], null, parseCssColor(style.color), 1.3)], { x: ax, y: ay, w: a, h: a / 2 }, alpha));
        textBox = { ...box, w: box.w - a - 4 };
      }
      if (label) mirrorText(el, style, textBox, label, alpha, {});
    }
  }

  /**
   * Draws a control's text by laying it out in a temporary element with the control's font,
   * padding and size, at the control's position, and measuring that like any other text.
   */
  function mirrorText(
    el: Element,
    style: CSSStyleDeclaration,
    box: Rect,
    text: string,
    alpha: number,
    opts: { multiline?: boolean; placeholder?: boolean; center?: boolean },
  ): void {
    const r = el.getBoundingClientRect();
    const cb = contentBox(style, box);
    const mirror = doc.createElement("div");
    const ms = mirror.style;
    for (const prop of ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "letter-spacing", "word-spacing", "text-transform", "text-align", "direction", "tab-size"])
      ms.setProperty(prop, style.getPropertyValue(prop));
    ms.position = "fixed";
    ms.left = `${r.left + (cb.x - box.x)}px`;
    ms.top = `${r.top + (cb.y - box.y)}px`;
    ms.width = `${cb.w}px`;
    ms.height = `${cb.h}px`;
    ms.margin = "0";
    ms.padding = "0";
    ms.border = "0";
    ms.overflow = "hidden";
    ms.boxSizing = "content-box";
    ms.pointerEvents = "none";
    ms.visibility = "visible";
    ms.color = opts.placeholder ? win.getComputedStyle(el, "::placeholder").color || "rgb(117,117,117)" : style.color;
    if (opts.multiline) {
      ms.whiteSpace = "pre-wrap";
      ms.overflowWrap = "break-word";
      ms.lineHeight = style.lineHeight;
    } else {
      // Centred like the control's own text; flexbox rather than a box-tall line-height, which
      // WebKit reports as tall per-word rectangles.
      ms.whiteSpace = "pre";
      ms.lineHeight = "normal";
      ms.display = "flex";
      ms.alignItems = "center";
      if (opts.center) ms.justifyContent = "center";
      else if (/right|end/.test(style.textAlign)) ms.justifyContent = "flex-end";
    }
    mirror.textContent = text;
    doc.body.appendChild(mirror);
    try {
      prims.push({ type: "clip-start", ...cb, radii: null });
      emitText(mirror.firstChild as Text, mirror, alpha);
      prims.push({ type: "clip-end" });
    } finally {
      mirror.remove();
    }
  }

  async function visit(el: Element, parentAlpha: number): Promise<void> {
    const style = win.getComputedStyle(el);
    if (style.display === "none" || (options.skip && el.matches(options.skip)))
      return;
    const alpha = parentAlpha * (parseFloat(style.opacity) || 0);
    if (alpha <= 0.001) return;
    await tick();

    const first = prims.length;
    const close = openEffects(el, style);
    try {
      await paintElement(el, style, alpha);
    } finally {
      close();
    }
    const name = el.getAttribute("data-pdf-field");
    if (name !== null) markField(el, style, name, first);
  }

  /** The words drawn since `first` belong to the field `name` (an inner field keeps its own). */
  function markField(el: Element, style: CSSStyleDeclaration, name: string, first: number): void {
    if (!FIELD_NAME.test(name)) {
      noteOnce("field-name", `data-pdf-field="${name.slice(0, 40)}" is not a valid field name (letters, digits, _ - .)`);
      return;
    }
    const r = el.getBoundingClientRect();
    const px = (v: string) => parseFloat(v) || 0;
    const left = px(style.borderLeftWidth) + px(style.paddingLeft);
    const right = px(style.borderRightWidth) + px(style.paddingRight);
    const top = px(style.borderTopWidth) + px(style.paddingTop);
    const bottom = px(style.borderBottomWidth) + px(style.paddingBottom);
    const rtl = style.direction === "rtl";
    const a = style.textAlign;
    const align: FieldAlign =
      a === "center" || a === "-webkit-center"
        ? "center"
        : a === "right" || a === "-webkit-right" || (a === "end" && !rtl) || (a === "start" && rtl)
          ? "right"
          : "left";
    const index = fields.length;
    fields.push({
      name,
      x: r.left - ox + left,
      y: r.top - oy + top,
      w: Math.max(0, r.width - left - right),
      h: Math.max(0, r.height - top - bottom),
      align,
    });
    for (let i = first; i < prims.length; i++) {
      const p = prims[i]!;
      if (p.type === "text" && p.field === undefined) p.field = index;
      else if (p.type === "image" && p.shadowOfText && p.field === undefined) p.field = index;
    }
  }

  async function paintElement(
    el: Element,
    style: CSSStyleDeclaration,
    alpha: number,
  ): Promise<void> {
    const box = rel(el.getBoundingClientRect());
    const painted = style.visibility !== "hidden" && box.w > 0 && box.h > 0;
    const tag = el.tagName.toLowerCase();
    // Where the box really is on the page (through any transform), for the page breaker.
    const vb = band(box.y, box.y + box.h, box.x, box.x + box.w);

    if (tag === "svg") {
      if (painted) await emitSvg(el, style, box, alpha);
      return;
    }

    let radii: Radii | null = null;
    if (painted) radii = await emitDecoration(style, box, alpha);

    if (tag === "img") {
      if (painted) emitImage(el as HTMLImageElement, style, box, alpha);
      emitLink(el.closest("a[href]"), el, alpha);
      return;
    }

    if (tag === "canvas") {
      if (painted) await emitCanvas(el as HTMLCanvasElement, style, box, alpha);
      return;
    }

    if (tag === "iframe") {
      if (painted) await emitFrame(el as HTMLIFrameElement, style, box);
      return;
    }

    if (tag === "input" || tag === "textarea" || tag === "select") {
      if (painted) {
        emitFormControl(el, style, box, alpha);
        placed(box.y, box.y + box.h);
      }
      return;
    }

    if (painted && style.display === "list-item") emitMarker(el, style, box, alpha);

    if (tag === "a" && painted) emitLink(el, el, alpha);

    // A visibly boxed block (card, tile, row) is a soft keep-together band: the
    // breaker protects it if it is small enough to fit comfortably on a page.
    if (painted && el !== root && box.h > 8 && box.h < 700) {
      const boxed =
        parseCssColor(css(style, "background-color")).a > 0.05 ||
        (css(style, "background-image") || "none") !== "none" ||
        (["top", "right", "bottom", "left"] as const).some(
          (side) =>
            parseFloat(css(style, `border-${side}-width`)) > 0 &&
            css(style, `border-${side}-style`) !== "none",
        );
      if (boxed) avoid.push({ top: vb.top, bottom: vb.bottom, soft: true });
    }

    if (
      painted &&
      (el.tagName === "TR" ||
        el.tagName === "LI" ||
        el.tagName === "FIGURE" ||
        (el as HTMLElement).dataset?.pdfBreak === "avoid" ||
        style.breakInside === "avoid" ||
        style.pageBreakInside === "avoid")
    ) {
      avoid.push({ top: vb.top, bottom: vb.bottom });
    }

    const pdfBreak = (el as HTMLElement).dataset?.pdfBreak;
    const forcedBefore =
      pdfBreak === "before" ||
      PAGE_BREAK.test(css(style, "break-before")) ||
      PAGE_BREAK.test(css(style, "page-break-before"));
    const forcedAfter =
      pdfBreak === "after" ||
      PAGE_BREAK.test(css(style, "break-after")) ||
      PAGE_BREAK.test(css(style, "page-break-after"));
    if (forcedBefore && el !== root && box.h >= 0) breaks.push(vb.top);

    if (el.id && linkedIds.has(el.id)) anchors[el.id] ??= vb.top;

    const heading = /^h([1-6])$/.exec(tag);
    if (heading && painted) {
      const text = ((el as HTMLElement).innerText || el.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (text)
        headings.push({ level: Number(heading[1]), text: text.slice(0, 200), y: vb.top });
    }

    if (tag === "table" && painted) {
      const head = (el as HTMLTableElement).tHead;
      if (head && head.rows.length) {
        const h = rel(head.getBoundingClientRect());
        const hb = band(h.y, h.y + h.h, h.x, h.x + h.w);
        // A header repeated inside a transform (a shrunk wide table) would need the transform
        // too; repeat only untransformed ones.
        if (h.h > 0 && !transformStack.length)
          repeats.push({
            top: vb.top,
            bottom: vb.bottom,
            headTop: hb.top,
            headBottom: hb.bottom,
          });
      }
    }

    const clips =
      painted &&
      el.childNodes.length > 0 &&
      (style.overflowX !== "visible" || style.overflowY !== "visible");
    if (clips) {
      prims.push({ type: "clip-start", ...box, radii });
      // Text is clipped at the padding box; ellipsis applies to a block that clips horizontally.
      const inner = {
        x: box.x + px(style.borderLeftWidth),
        y: box.y + px(style.borderTopWidth),
        w: box.w - px(style.borderLeftWidth) - px(style.borderRightWidth),
        h: box.h - px(style.borderTopWidth) - px(style.borderBottomWidth),
      };
      const outer = clipStack[clipStack.length - 1];
      const x0 = Math.max(inner.x, outer?.x ?? -Infinity);
      const y0 = Math.max(inner.y, outer?.y ?? -Infinity);
      const x1 = Math.min(inner.x + inner.w, outer ? outer.x + outer.w : Infinity);
      const y1 = Math.min(inner.y + inner.h, outer ? outer.y + outer.h : Infinity);
      clipStack.push({
        x: x0,
        y: y0,
        w: Math.max(0, x1 - x0),
        h: Math.max(0, y1 - y0),
        ellipsis: style.textOverflow === "ellipsis" && style.overflowX !== "visible",
      });
    }

    const firstChildPrim = prims.length;
    const clamped =
      clips && /^\d+$/.test(String((style as unknown as { webkitLineClamp?: string }).webkitLineClamp ?? ""));
    // A closed <details> shows only its <summary>.
    const closedDetails = tag === "details" && !(el as HTMLDetailsElement).open;
    const summary = closedDetails ? el.querySelector(":scope > summary") : null;
    try {
      for (const child of Array.from(el.childNodes)) {
        if (closedDetails && child !== summary) continue;
        if (child.nodeType === 1) await visit(child as Element, alpha);
        else if (child.nodeType === 3 && (child.textContent ?? "").trim())
          emitText(child as Text, el, alpha);
      }
      // -webkit-line-clamp: the last line shown ends in "…", dropping words that leave it no room.
      if (clamped) clampEllipsis(el, clipStack[clipStack.length - 1]!, firstChildPrim);
    } finally {
      if (clips) clipStack.pop();
    }

    if (clips) prims.push({ type: "clip-end" });

    // Keep a heading, a table header, or anything marked `break-after: avoid` with what follows.
    if (
      painted &&
      (heading ||
        tag === "thead" ||
        /^avoid/.test(css(style, "break-after")) ||
        css(style, "page-break-after") === "avoid")
    ) {
      keepFrom = { top: vb.top, after: vb.bottom };
    }
    if (forcedAfter && el !== root) breaks.push(vb.bottom);
  }

  await visit(root, 1);
  progress?.(1);

  const bottom = prims.reduce(
    (max, p) => (isScopePrim(p) ? max : Math.max(max, p.y + p.h)),
    0,
  );
  // Each block's lines: words whose tops are within half a line of each other share a line.
  const paragraphs: number[][] = [];
  for (const words of blockWords.values()) {
    if (words.length < 4) continue;
    const boxes: [number, number][] = [];
    for (let i = 0; i < words.length; i += 2) boxes.push([words[i]!, words[i + 1]!]);
    boxes.sort((a, b) => a[0] - b[0]);
    const lines: [number, number][] = [];
    for (const [top, bottom] of boxes) {
      const line = lines[lines.length - 1];
      if (line && top < line[0] + (line[1] - line[0]) / 2) {
        line[1] = Math.max(line[1], bottom);
      } else lines.push([top, bottom]);
    }
    if (lines.length >= 2) paragraphs.push(lines.flat());
  }

  // Every word of a line gives the same band: keep each once (a 5000-row table had 40000).
  const seen = new Set<string>();
  const uniqueAvoid = avoid.filter((b) => {
    const key = `${Math.round(b.top * 100)},${Math.round(b.bottom * 100)},${b.soft ? 1 : b.keep ? 2 : 0}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return {
    prims,
    ...(options.tags ? { tags } : {}),
    ...(fields.length ? { fields } : {}),
    avoid: uniqueAvoid,
    paragraphs,
    breaks,
    repeats,
    anchors,
    headings,
    width: rootRect.width,
    height: Math.max(
      rootRect.height,
      (root as HTMLElement).scrollHeight || 0,
      Math.min(bottom, rootRect.height * 1.5),
    ),
    notes,
  };
}
