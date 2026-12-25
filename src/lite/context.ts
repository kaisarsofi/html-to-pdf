/** What the lite layout modules share: the drawing lists, and the values CSS gives a box or a text. */

import { parseCssColor, type Rgba } from "../core/color.js";
import type { Radii } from "../core/layout-math.js";
import type { BorderSide, Heading, Prim, RepeatBand, TextInfo } from "../core/layout-types.js";
import type { AvoidBand } from "../core/page-breaker.js";
import type { StructTag } from "../core/tagging.js";
import { NAMED_COLORS, toPx, type Computed } from "./css.js";
import type { FontStyle, Measurer } from "./fonts.js";
import type { LiteElement } from "./html.js";
import { backgroundPrims, shadowPrims } from "./paint.js";

export type Widths = { min: number; max: number };

export type Ctx = {
  m: Measurer;
  styles: Map<LiteElement, Computed>;
  images: Map<string, Uint8Array>;
  prims: Prim[];
  avoid: AvoidBand[];
  breaks: number[];
  paragraphs: number[][];
  repeats: RepeatBand[];
  headings: Heading[];
  anchors: { id: string; y: number }[];
  warnings: Set<string>;
  /** the top of a heading, to be kept with the next line placed */
  keepFrom: number | null;
  /** structure elements for a tagged PDF, or null */
  tags: StructTag[] | null;
  tagOf: Map<LiteElement, number>;
  widths: Map<LiteElement, Widths>;
  /** the borders each cell of a `border-collapse: collapse` table draws */
  collapsed: Map<LiteElement, BorderSide[]>;
  /** SVG pictures by `src`, parsed */
  svgs: Map<string, LiteElement>;
  /** how deep inside items being laid out again we are; past a few, they are not */
  relayouts: number;
  limits: { maxImagePixels: number; maxShapes: number };
};

/** What a box passes to the text inside it, beyond inherited CSS. */
export type Inherited = {
  alpha: number;
  underline: boolean;
  strike: boolean;
  overline: boolean;
  decoColor?: Rgba;
  href?: string;
};
export const PLAIN: Inherited = { alpha: 1, underline: false, strike: false, overline: false };

export const num = (v: string | undefined, fallback = 0): number => {
  const n = parseFloat(v ?? "");
  return Number.isFinite(n) ? n : fallback;
};
export const fontSizeOf = (s: Computed): number => num(s["font-size"], 16);
/** A property as px; null for auto, none, or a percentage of an unknown length. */
export const lengthOf = (s: Computed, key: string, percentOf: number | null): number | null =>
  toPx(s[key], fontSizeOf(s), percentOf);

export const isBlock = (s: Computed): boolean => {
  const d = s.display ?? "inline";
  return !/^(inline|inline-block|inline-flex|inline-table|inline-grid|contents|none|ruby.*)$/.test(d);
};

// ---- colours ---------------------------------------------------------------------------------

/** Elements drawn as a picture of their own size. */
export const isReplaced = (el: LiteElement): boolean => el.tag === "img" || el.tag === "svg";

const TRANSPARENT: Rgba = { r: 0, g: 0, b: 0, a: 0 };

function fromHsl(value: string): Rgba | null {
  const m = /^hsla?\(\s*(-?[\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value);
  if (!m) return null;
  const h = (((Number(m[1]) % 360) + 360) % 360) / 30;
  const sat = Math.min(1, Number(m[2]) / 100);
  const l = Math.min(1, Number(m[3]) / 100);
  const f = (n: number) => {
    const k = (n + h) % 12;
    return l - sat * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : Number(m[4]);
  return { r: f(0), g: f(8), b: f(4), a: Math.min(1, a) };
}

export function colorOf(value: string | undefined, current: Rgba = { r: 0, g: 0, b: 0, a: 1 }): Rgba {
  if (!value) return TRANSPARENT;
  const v = value.trim().toLowerCase();
  if (v === "currentcolor") return current;
  if (v === "transparent" || v === "none") return TRANSPARENT;
  return fromHsl(v) ?? parseCssColor(NAMED_COLORS[v] ?? v);
}

// ---- text ------------------------------------------------------------------------------------

export type TextStyle = {
  font: FontStyle;
  ascent: number;
  descent: number;
  lineHeight: number;
  letterSpacing: number;
  /** width of a space, spacing included */
  space: number;
  /** `word-spacing` is set, so words must be placed one by one */
  spaced: boolean;
  info: TextInfo;
};

export function fontOf(m: Measurer, s: Computed): FontStyle {
  const w = s["font-weight"];
  const weight = !w || w === "normal" ? 400 : w === "bold" || w === "bolder" ? 700 : w === "lighter" ? 300 : Math.min(900, Math.max(1, num(w, 400)));
  return {
    fontFamily: m.familyFor(s["font-family"] ?? "sans-serif"),
    fontWeight: String(weight),
    bold: weight >= 600,
    italic: /^(italic|oblique)/.test(s["font-style"] ?? ""),
    sizePx: fontSizeOf(s),
    ...(/small-caps/.test(s["font-variant"] ?? "") ? { smallCaps: true } : {}),
  };
}

const textCache = new WeakMap<Computed, Map<string, TextStyle>>();

export function textStyleOf(ctx: Ctx, s: Computed, inh: Inherited): TextStyle {
  let perStyle = textCache.get(s);
  if (!perStyle) textCache.set(s, (perStyle = new Map()));
  const key = `${inh.underline}${inh.strike}${inh.overline}${inh.decoColor ? JSON.stringify(inh.decoColor) : ""}`;
  let t = perStyle.get(key);
  if (t) return t;
  const font = fontOf(ctx.m, s);
  const { ascent, descent, normal } = ctx.m.metrics(font);
  const lh = s["line-height"];
  const lineHeight = !lh || lh === "normal" ? normal : /^[\d.]+$/.test(lh) ? Number(lh) * font.sizePx : (toPx(lh, font.sizePx, font.sizePx) ?? normal);
  const letterSpacing = toPx(s["letter-spacing"], font.sizePx) ?? 0;
  const wordSpacing = toPx(s["word-spacing"], font.sizePx) ?? 0;
  t = {
    font,
    ascent,
    descent,
    lineHeight,
    letterSpacing,
    space: ctx.m.width(" ", font) + letterSpacing + wordSpacing,
    spaced: wordSpacing !== 0,
    info: {
      fontFamily: font.fontFamily,
      fontWeight: font.fontWeight!,
      bold: font.bold,
      italic: font.italic,
      fontSizePt: font.sizePx * 0.75,
      color: colorOf(s.color ?? "#000"),
      ascent,
      letterSpacingPt: letterSpacing * 0.75,
      transform: "none", // already applied to the text
      underline: inh.underline,
      ...(inh.strike ? { strike: true } : {}),
      ...(inh.overline ? { overline: true } : {}),
      ...(inh.decoColor ? { decoColor: inh.decoColor } : {}),
      ...(font.smallCaps ? { smallCaps: "lower" as const } : {}),
      visible: s.visibility !== "hidden" && s.visibility !== "collapse",
    },
  };
  perStyle.set(key, t);
  return t;
}

export const textWidth = (ctx: Ctx, text: string, t: TextStyle): number =>
  ctx.m.width(text, t.font) + (t.letterSpacing ? t.letterSpacing * [...text].length : 0);

/** `inh` as the children of an element with style `s` get it. */
export function inheritedBy(el: LiteElement, s: Computed, inh: Inherited): Inherited {
  const line = s["text-decoration-line"] ?? "";
  const opacity = num(s.opacity, 1);
  const href = el.tag === "a" ? el.attrs.href : undefined;
  if (!line && opacity === 1 && !href) return inh;
  // `text-decoration: none` on a link removes the browser's underline, not an ancestor's.
  const own = /underline|line-through|overline/.test(line);
  const decoColor = own ? colorOf((s["text-decoration-color"] ?? s.color ?? "#000"), colorOf(s.color ?? "#000")) : inh.decoColor;
  return {
    alpha: inh.alpha * opacity,
    underline: inh.underline || /underline/.test(line),
    strike: inh.strike || /line-through/.test(line),
    overline: inh.overline || /overline/.test(line),
    ...(decoColor ? { decoColor } : {}),
    ...(href ? { href } : inh.href ? { href: inh.href } : {}),
  };
}

// ---- boxes -----------------------------------------------------------------------------------

const SIDES = ["top", "right", "bottom", "left"] as const;
type Side = (typeof SIDES)[number];

export type Edges = {
  mt: number; mr: number; mb: number; ml: number;
  pt: number; pr: number; pb: number; pl: number;
  bt: number; br: number; bb: number; bl: number;
  /** padding and border, left + right and top + bottom */
  h: number;
  v: number;
};

export function borderWidth(s: Computed, side: Side): number {
  const style = s[`border-${side}-style`];
  if (!style || style === "none" || style === "hidden") return 0;
  return Math.max(0, lengthOf(s, `border-${side}-width`, null) ?? 3);
}

/** Margins, borders and padding in px. Percentages are of the containing block's width. */
export function edgesOf(s: Computed, containing: number | null): Edges {
  const len = (k: string) => lengthOf(s, k, containing) ?? 0;
  const pad = (k: string) => Math.max(0, len(k));
  const e = {
    mt: len("margin-top"), mr: len("margin-right"), mb: len("margin-bottom"), ml: len("margin-left"),
    pt: pad("padding-top"), pr: pad("padding-right"), pb: pad("padding-bottom"), pl: pad("padding-left"),
    bt: borderWidth(s, "top"), br: borderWidth(s, "right"), bb: borderWidth(s, "bottom"), bl: borderWidth(s, "left"),
  };
  return { ...e, h: e.pl + e.pr + e.bl + e.br, v: e.pt + e.pb + e.bt + e.bb };
}

export function radiiOf(s: Computed, w: number, h: number): Radii | null {
  const r = (corner: string) => {
    const v = s[`border-${corner}-radius`];
    return v ? Math.max(0, toPx(v.split(/\s+/)[0], fontSizeOf(s), Math.min(w, h)) ?? 0) : 0;
  };
  const tl = r("top-left"), tr = r("top-right"), br = r("bottom-right"), bl = r("bottom-left");
  if (!tl && !tr && !br && !bl) return null;
  // Scaled down together where they would overlap, as CSS does.
  const f = Math.min(1, w / (tl + tr || 1), w / (bl + br || 1), h / (tl + bl || 1), h / (tr + br || 1));
  const c = (v: number) => ({ x: v * f, y: v * f });
  return { tl: c(tl), tr: c(tr), br: c(br), bl: c(bl) };
}

/** A box's background and border, to go under its content. */
export function decorationOf(ctx: Ctx, s: Computed, x: number, y: number, w: number, h: number, alpha: number): Prim[] {
  if (w <= 0 || h <= 0 || s.visibility === "hidden" || s.visibility === "collapse") return [];
  const out: Prim[] = [];
  const box = { x, y, w, h };
  const radii = radiiOf(s, w, h);
  // `background-clip: text` colours the text instead (see `layoutDocument`).
  const clipped = /text/.test(s["background-clip"] ?? s["-webkit-background-clip"] ?? "");
  const bg = clipped ? TRANSPARENT : colorOf(s["background-color"]);
  const layers = clipped ? [] : backgroundPrims(ctx, s, box, radii, alpha);
  out.push(...shadowPrims(ctx, s, box, radii, alpha));
  if (bg.a > 0) out.push({ type: "rect", x, y, w, h, radii, color: bg, alpha });
  out.push(...layers);
  const current = colorOf(s.color ?? "#000");
  const sides: BorderSide[] = SIDES.map((side) => ({
    w: borderWidth(s, side),
    kind: s[`border-${side}-style`] ?? "none",
    color: colorOf(s[`border-${side}-color`] ?? "currentcolor", current),
  }));
  if (sides.some((b) => b.w > 0 && b.color.a > 0)) out.push({ type: "border", x, y, w, h, radii, alpha, sides });
  return out;
}

/** Puts prims into the drawing order at the given positions (counted before any is inserted). */
export function insertAll(ctx: Ctx, inserts: { at: number; prims: Prim[] }[]): void {
  const list = inserts.filter((i) => i.prims.length).sort((a, b) => a.at - b.at);
  if (!list.length) return;
  const start = list[0]!.at;
  const tail = ctx.prims.slice(start);
  ctx.prims.length = start;
  let k = 0;
  for (let i = 0; i <= tail.length; i++) {
    for (; k < list.length && list[k]!.at === start + i; k++) for (const p of list[k]!.prims) ctx.prims.push(p);
    if (i < tail.length) ctx.prims.push(tail[i]!);
  }
}

// ---- moving what was drawn -------------------------------------------------------------------

export type Mark = { prims: number; avoid: number; paragraphs: number; breaks: number; headings: number; anchors: number; repeats: number };

export const mark = (ctx: Ctx): Mark => ({
  prims: ctx.prims.length, avoid: ctx.avoid.length, paragraphs: ctx.paragraphs.length, breaks: ctx.breaks.length,
  headings: ctx.headings.length, anchors: ctx.anchors.length, repeats: ctx.repeats.length,
});

/** Moves one drawing operation, with everything in it that has a position. */
export function shiftPrim(p: Prim, dx: number, dy: number): void {
  if (!("x" in p)) return;
  p.x += dx;
  p.y += dy;
  if (p.type === "text") p.baseline += dy;
  else if (p.type === "gradient" || p.type === "alpha-gradient") {
    const { x0, y0, x1, y1 } = p.axis;
    p.axis = { x0: x0 + dx, y0: y0 + dy, x1: x1 + dx, y1: y1 + dy };
  } else if (p.type === "vector") {
    p.userToPx = { ...p.userToPx, tx: p.userToPx.tx + dx, ty: p.userToPx.ty + dy };
  } else if (p.type === "shape-clip-start") {
    p.segments = p.segments.map((s) =>
      s.op === "C" ? { ...s, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x2 + dx, y2: s.y2 + dy, x: s.x + dx, y: s.y + dy }
      : s.op === "M" || s.op === "L" ? { ...s, x: s.x + dx, y: s.y + dy }
      : s,
    );
  } else if (p.type === "transform-start") {
    const [a, b, c, d, e, f] = p.matrix;
    p.matrix = [a, b, c, d, e + dx - a * dx - c * dy, f + dy - b * dx - d * dy];
  }
}

/** Moves everything recorded between two marks by (dx, dy). */
export function move(ctx: Ctx, from: Mark, to: Mark, dx: number, dy: number): void {
  if (!dx && !dy) return;
  for (let i = from.prims; i < to.prims; i++) shiftPrim(ctx.prims[i]!, dx, dy);
  if (!dy) return;
  for (let i = from.avoid; i < to.avoid; i++) {
    ctx.avoid[i]!.top += dy;
    ctx.avoid[i]!.bottom += dy;
  }
  for (let i = from.paragraphs; i < to.paragraphs; i++) ctx.paragraphs[i] = ctx.paragraphs[i]!.map((v) => v + dy);
  for (let i = from.breaks; i < to.breaks; i++) ctx.breaks[i]! += dy;
  for (let i = from.headings; i < to.headings; i++) ctx.headings[i]!.y += dy;
  for (let i = from.anchors; i < to.anchors; i++) ctx.anchors[i]!.y += dy;
  for (let i = from.repeats; i < to.repeats; i++) {
    const r = ctx.repeats[i]!;
    r.top += dy;
    r.bottom += dy;
    r.headTop += dy;
    r.headBottom += dy;
  }
}

/** Something that must stay whole was placed at [top, bottom]; a heading before it is kept with it. */
export function placed(ctx: Ctx, top: number, bottom: number): void {
  ctx.avoid.push({ top, bottom });
  if (ctx.keepFrom !== null) {
    if (top >= ctx.keepFrom) ctx.avoid.push({ top: ctx.keepFrom, bottom, keep: true });
    ctx.keepFrom = null;
  }
}

// ---- tagged PDF ------------------------------------------------------------------------------

const CONTAINERS: Record<string, string> = {
  ul: "L", ol: "L", li: "LI", table: "Table", thead: "THead", tbody: "TBody", tfoot: "TFoot", tr: "TR", td: "TD",
  th: "TH", blockquote: "BlockQuote", section: "Sect", article: "Art", nav: "Sect", aside: "Sect", figure: "Figure",
};

function ensureTag(ctx: Ctx, el: LiteElement, role: string, alt?: string): number {
  const hit = ctx.tagOf.get(el);
  if (hit !== undefined) return hit;
  let parent: number | undefined;
  for (let a = el.parent; a; a = a.parent) {
    if (!CONTAINERS[a.tag]) continue;
    parent = ensureTag(ctx, a, CONTAINERS[a.tag]!);
    break;
  }
  ctx.tags!.push({ role, ...(parent !== undefined ? { parent } : {}), ...(alt ? { alt } : {}) });
  ctx.tagOf.set(el, ctx.tags!.length - 1);
  return ctx.tags!.length - 1;
}

/** The structure element of the text in block `el`, for a tagged PDF. */
export function textTag(ctx: Ctx, el: LiteElement): { tag?: number } {
  if (!ctx.tags) return {};
  const role = /^h[1-6]$/.test(el.tag) ? el.tag.toUpperCase() : /^(li|td|th)$/.test(el.tag) ? CONTAINERS[el.tag]! : el.tag === "caption" ? "Caption" : "P";
  return { tag: ensureTag(ctx, el, role) };
}

export function imageTag(ctx: Ctx, el: LiteElement): { tag?: number } {
  const alt = el.attrs.alt ?? el.attrs["aria-label"] ?? el.attrs.title;
  return ctx.tags && alt ? { tag: ensureTag(ctx, el, "Figure", alt) } : {};
}
