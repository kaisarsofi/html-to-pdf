/**
 * The lite layout engine: places parsed, styled HTML the way a browser would for a printed document
 * (blocks, lines of text, lists, tables, flex rows, images) and produces the drawing operations the
 * browser measurer does, for the same PDF writer.
 *
 * Geometry is in CSS px from the top-left of the content area, which is as wide as the page's.
 */

import { insetRadii } from "../core/layout-math.js";
import type { Layout } from "../core/layout-types.js";
import {
  PLAIN,
  decorationOf,
  edgesOf,
  inheritedBy,
  insertAll,
  isBlock,
  isReplaced,
  lengthOf,
  num,
  placed,
  radiiOf,
  textStyleOf,
  textTag,
  textWidth,
  type Ctx,
  type Inherited,
  type Widths,
} from "./context.js";
import type { Computed } from "./css.js";
import { flexWidths, layoutFlex } from "./flex.js";
import { gridWidths, layoutGrid } from "./grid.js";
import type { LiteElement, LiteNode } from "./html.js";
import { collect, imageAtom, isInline, layoutLines, tokenWidths } from "./inline.js";
import type { Measurer } from "./fonts.js";
import { textFill, cssColor } from "./paint.js";
import { collapseBorders, layoutTable, tableWidths } from "./table.js";

/** Two vertical margins that touch: the larger one, less any negative one. */
const collapse = (a: number, b: number) => Math.max(a, b, 0) + Math.min(a, b, 0);

const isFlow = (s: Computed) => !/^(table|flex|grid|inline)/.test(s.display ?? "block");

/** The children that take part in layout: whitespace between blocks does not. */
export function flowChildren(ctx: Ctx, el: LiteElement): LiteNode[] {
  return el.children.filter((c) => {
    // A closed <details> shows only its <summary>.
    if (el.tag === "details" && el.attrs.open === undefined && (c.kind === "text" || c.tag !== "summary")) return false;
    return c.kind === "text" || ctx.styles.get(c)!.display !== "none";
  });
}

const isBlank = (n: LiteNode, s: Computed) => n.kind === "text" && !n.text.trim() && !/^(pre|pre-wrap|break-spaces)$/.test(s["white-space"] ?? "");

/** A box's top margin, joined with its first child's when nothing separates them. */
function topMargin(ctx: Ctx, el: LiteElement, s: Computed, width: number): number {
  const e = edgesOf(s, width);
  if (e.bt || e.pt || !isFlow(s)) return e.mt;
  const first = flowChildren(ctx, el).find((n) => !isBlank(n, s));
  if (!first || first.kind === "text" || isInline(ctx, first)) return e.mt;
  return collapse(e.mt, topMargin(ctx, first, ctx.styles.get(first)!, width));
}

/** An image's style without what the box around it takes care of. */
const bare = (s: Computed): Computed => ({ ...s, "margin-top": "0", "margin-right": "0", "margin-bottom": "0", "margin-left": "0" });

// ---- widths ----------------------------------------------------------------------------------

/** The narrowest and widest an element's content wants to be. */
export function contentWidths(ctx: Ctx, el: LiteElement, s: Computed): Widths {
  const hit = ctx.widths.get(el);
  if (hit) return hit;
  let out: Widths;
  if (isReplaced(el)) {
    const image = imageAtom(ctx, el, bare(s), 0, 1, true);
    out = { min: image?.min ?? 0, max: image?.width ?? 0 };
  } else if (s.display === "table" || s.display === "inline-table") out = tableWidths(ctx, el, s);
  else if (s.display === "flex" || s.display === "inline-flex") out = flexWidths(ctx, el, s);
  else if (s.display === "grid" || s.display === "inline-grid") out = gridWidths(ctx, el, s);
  else {
    out = { min: 0, max: 0 };
    let inline: LiteNode[] = [];
    const flush = () => {
      if (!inline.length) return;
      const w = tokenWidths(collect(ctx, inline, s, PLAIN, 0, true));
      if (/^(nowrap|pre)$/.test(s["white-space"] ?? "")) w.min = w.max;
      out = { min: Math.max(out.min, w.min), max: Math.max(out.max, w.max) };
      inline = [];
    };
    for (const child of flowChildren(ctx, el)) {
      if (isInline(ctx, child)) {
        inline.push(child);
        continue;
      }
      flush();
      const w = outerWidths(ctx, child as LiteElement, ctx.styles.get(child as LiteElement)!, null);
      out = { min: Math.max(out.min, w.min), max: Math.max(out.max, w.max) };
    }
    flush();
  }
  ctx.widths.set(el, out);
  return out;
}

/** The same for the whole element, margins included, with its own width properties applied. */
export function outerWidths(ctx: Ctx, el: LiteElement, s: Computed, containing: number | null): Widths {
  const e = edgesOf(s, containing);
  const inset = s["box-sizing"] === "border-box";
  const get = (k: string) => {
    const v = lengthOf(s, k, containing);
    return v === null ? null : inset ? Math.max(v, e.h) : v + e.h;
  };
  const explicit = get("width");
  let { min, max } = explicit !== null ? { min: explicit, max: explicit } : contentWidths(ctx, el, s);
  if (explicit === null) {
    min += e.h;
    max += e.h;
  }
  const maxW = get("max-width"), minW = get("min-width");
  if (maxW !== null) {
    min = Math.min(min, maxW);
    max = Math.min(max, maxW);
  }
  if (minW !== null) {
    min = Math.max(min, minW);
    max = Math.max(max, minW);
  }
  return { min: min + e.ml + e.mr, max: max + e.ml + e.mr };
}

// ---- blocks ----------------------------------------------------------------------------------

export type BoxResult = {
  /** of the border box */
  height: number;
  width: number;
  /** the first line's baseline, or null */
  baseline: number | null;
  /** the bottom margin, joined with the last child's when nothing separates them */
  marginBottom: number;
  /** with `how.defer`: draws the background and border, `height` tall (see `Laid.finish`) */
  decorate?: (height: number, shift: number) => number;
};

const FORCED = /^(page|always|left|right|recto|verso)$/;

/**
 * Lays out `el` with its border box's top at `y`, in a container that starts at `x` and is `width`
 * wide. `how.width` and `how.height` fix the border box's size (content may still make it taller);
 * `how.root` keeps its children's margins inside it (a flex item, an inline-block); `how.defer`
 * leaves the background to the caller.
 */
export function layoutBox(ctx: Ctx, el: LiteElement, s: Computed, x: number, y: number, width: number, inh: Inherited, how: { width?: number; height?: number; root?: boolean; defer?: boolean } = {}): BoxResult {
  const e = edgesOf(s, width);
  if (isReplaced(el)) {
    const image = imageAtom(ctx, el, bare(s), width, inh.alpha, false);
    const nothing = { decorate: () => 0 };
    if (!image) return { height: 0, width: 0, baseline: null, marginBottom: 0, ...nothing };
    const spare = Math.max(0, width - image.width - e.ml - e.mr);
    image.draw(x + e.ml + (s["margin-left"] === "auto" ? (s["margin-right"] === "auto" ? spare / 2 : spare) : 0), y);
    placed(ctx, y, y + image.height);
    return { height: image.height, width: image.width, baseline: y + image.height, marginBottom: e.mb, ...nothing };
  }
  const inset = s["box-sizing"] === "border-box";
  const get = (k: string, pct: number | null, pad: number) => {
    const v = lengthOf(s, k, pct);
    return v === null ? null : Math.max(0, inset ? v - pad : v);
  };

  let inner = width - e.ml - e.mr - e.h;
  if (how.width !== undefined) inner = how.width - e.h;
  else {
    const explicit = get("width", width, e.h);
    if (explicit !== null) inner = explicit;
    else if (s.display === "table") inner = Math.min(inner, contentWidths(ctx, el, s).max);
    const maxW = get("max-width", width, e.h), minW = get("min-width", width, e.h);
    if (maxW !== null) inner = Math.min(inner, maxW);
    if (minW !== null) inner = Math.max(inner, minW);
  }
  inner = Math.max(0, inner);

  // Auto margins centre a narrower block, or push it to the right.
  let left = x + e.ml;
  const free = width - e.ml - e.mr - e.h - inner;
  if (how.width === undefined && free > 0 && s["margin-left"] === "auto") left += s["margin-right"] === "auto" ? free / 2 : free;

  if (FORCED.test(s["break-before"] ?? "") && y > 0) ctx.breaks.push(y);
  if (el.attrs.id) ctx.anchors.push({ id: el.attrs.id, y });
  const at = ctx.prims.length;
  const own = inheritedBy(el, s, inh);
  const cx = left + e.bl + e.pl;
  const cy = y + e.bt + e.pt;

  const h = how.height !== undefined ? Math.max(0, how.height - e.v) : get("height", null, e.v), minH = get("min-height", null, e.v);
  const atLeast = h !== null || minH !== null ? Math.max(h ?? 0, minH ?? 0) : null;
  let contentH: number;
  let baseline: number | null = null;
  let marginBottom = e.mb;
  if (s.display === "table") {
    ({ height: contentH, baseline } = layoutTable(ctx, el, s, cx, cy, inner, own, atLeast));
  } else if (s.display === "flex") {
    ({ height: contentH, baseline } = layoutFlex(ctx, el, s, cx, cy, inner, own, atLeast));
  } else if (s.display === "grid") {
    ({ height: contentH, baseline } = layoutGrid(ctx, el, s, cx, cy, inner, own, atLeast));
  } else {
    const flows = !how.root;
    const r = layoutChildren(ctx, el, s, cx, cy, inner, own, flows && !e.bt && !e.pt);
    contentH = r.height;
    baseline = r.baseline;
    const auto = !s.height || s.height === "auto";
    if (flows && !e.bb && !e.pb && auto && !s["min-height"]) marginBottom = collapse(marginBottom, r.trailing);
    else contentH += Math.max(0, r.trailing);
  }
  // Everything here grows past its height, rather than spill over what follows it.
  if (atLeast !== null) contentH = Math.max(contentH, atLeast);
  const height = contentH + e.v;
  const outer = inner + e.h;

  // `overflow: hidden` matters for rounded corners, which cut what is inside.
  const cut = /^(hidden|clip)/.test(s.overflow ?? "") && ctx.prims.length > at ? radiiOf(s, outer, height) : null;
  if (cut) ctx.prims.push({ type: "clip-end" });
  const decorate = (tall: number, shift: number): number => {
    const prims = decorationOf(ctx, s, left, y, outer, tall, own.alpha);
    if (cut) {
      // Inside the border, which stays whole.
      const radii = radiiOf(s, outer, tall);
      const inside = { x: left + e.bl, y: y + e.bt, w: outer - e.bl - e.br, h: tall - e.bt - e.bb };
      prims.push({ type: "clip-start", ...inside, radii: radii && insetRadii(radii, e.bt, e.br, e.bb, e.bl) });
    }
    insertAll(ctx, [{ at: at + shift, prims }]);
    return prims.length;
  };
  if (!how.defer) decorate(height, 0);
  if (s.display === "list-item") marker(ctx, el, s, cx, baseline, own);
  if (/^avoid/.test(s["break-inside"] ?? "")) ctx.avoid.push({ top: y, bottom: y + height });
  if (/^h[1-6]$/.test(el.tag)) {
    const text = textOf(el).replace(/\s+/g, " ").trim();
    if (text) ctx.headings.push({ level: Number(el.tag[1]), text: text.slice(0, 200), y });
  }
  if (/^h[1-6]$/.test(el.tag) || /^avoid/.test(s["break-after"] ?? "")) ctx.keepFrom = y;
  if (FORCED.test(s["break-after"] ?? "")) ctx.breaks.push(y + height);
  return { height, width: outer, baseline, marginBottom, decorate };
}

const textOf = (n: LiteNode): string => (n.kind === "text" ? n.text : n.children.map(textOf).join(""));

/** Stacks an element's children: runs of inline content as lines, blocks below each other. */
export function layoutChildren(ctx: Ctx, el: LiteElement, s: Computed, x: number, y: number, width: number, inh: Inherited, joinTop = false): { height: number; baseline: number | null; trailing: number } {
  let cursor = y;
  /** the bottom margin of the block above, or null at the top of the box */
  let above: number | null = null;
  let baseline: number | null = null;
  let inline: LiteNode[] = [];

  const flush = () => {
    const nodes = inline;
    inline = [];
    if (nodes.every((n) => isBlank(n, s))) return;
    const words = collect(ctx, nodes, s, inh, width);
    if (!words.length) return;
    cursor += above ?? 0;
    above = 0;
    const r = layoutLines(ctx, words, el, s, x, cursor, width);
    baseline ??= r.baseline;
    cursor += r.height;
  };

  for (const child of flowChildren(ctx, el)) {
    if (isInline(ctx, child)) {
      inline.push(child);
      continue;
    }
    flush();
    const c = child as LiteElement;
    const cs = ctx.styles.get(c)!;
    const top = topMargin(ctx, c, cs, width);
    const before: { cursor: number; above: number | null } = { cursor, above };
    // At the very top, the margin was already counted as this box's own (see topMargin).
    cursor += above === null ? (joinTop ? 0 : top) : collapse(above, top);
    const r = layoutBox(ctx, c, cs, x, cursor, width, inh);
    baseline ??= r.baseline;
    if (r.height === 0 && isFlow(cs) && !isReplaced(c)) {
      // An empty block takes no room: the margins around it meet through it.
      cursor = before.cursor;
      above = before.above === null ? null : collapse(collapse(before.above, top), r.marginBottom);
      continue;
    }
    cursor += r.height;
    above = r.marginBottom;
  }
  flush();
  return { height: cursor - y, baseline, trailing: above ?? 0 };
}

// ---- lists -----------------------------------------------------------------------------------

const ROMAN: [number, string][] = [
  [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
];
function roman(n: number): string {
  if (n < 1 || n > 3999) return String(n);
  let out = "";
  for (const [value, digits] of ROMAN) for (; n >= value; n -= value) out += digits;
  return out;
}
function letters(n: number): string {
  if (n < 1) return String(n);
  let out = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(97 + ((n - 1) % 26)) + out;
  return out;
}

/** Numbers of a list's items, worked out once per list. */
const numbers = new WeakMap<LiteElement, Map<LiteElement, number>>();
function numberOf(li: LiteElement): number {
  const list = li.parent;
  if (!list) return 1;
  let map = numbers.get(list);
  if (!map) {
    map = new Map();
    let n = num(list.attrs.start, 1);
    for (const c of list.children) {
      if (c.kind !== "element" || c.tag !== "li") continue;
      if (c.attrs.value !== undefined) n = num(c.attrs.value, n);
      map.set(c, n++);
    }
    numbers.set(list, map);
  }
  return map.get(li) ?? 1;
}

function marker(ctx: Ctx, el: LiteElement, s: Computed, x: number, baseline: number | null, inh: Inherited): void {
  const type = s["list-style-type"] ?? "disc";
  if (type === "none" || baseline === null) return;
  const t = textStyleOf(ctx, s, PLAIN);
  if (!t.info.visible) return;
  const px = t.font.sizePx;
  if (type === "disc" || type === "circle" || type === "square") {
    // Drawn as shapes, sized and placed as Chrome does: no font needed, and nothing odd in copied text.
    const third = Math.floor((Math.round(t.ascent) * 2) / 3);
    const d = (third + 1) / 2;
    const box = { x: x - third - 7, y: baseline - t.ascent / 2, w: d, h: d };
    const r = { x: d / 2, y: d / 2 };
    const radii = type === "square" ? null : { tl: r, tr: r, br: r, bl: r };
    const { color } = t.info;
    if (type === "circle") ctx.prims.push({ type: "border", ...box, radii, alpha: inh.alpha, sides: Array.from({ length: 4 }, () => ({ w: 1, kind: "solid", color })) });
    else ctx.prims.push({ type: "rect", ...box, radii, color, alpha: inh.alpha });
    return;
  }
  const n = numberOf(el);
  const text =
    (type === "decimal-leading-zero" ? String(n).padStart(2, "0")
    : type === "lower-roman" ? roman(n)
    : type === "upper-roman" ? roman(n).toUpperCase()
    : /^lower-(alpha|latin)$/.test(type) ? letters(n)
    : /^upper-(alpha|latin)$/.test(type) ? letters(n).toUpperCase()
    : String(n)) + ".";
  const w = textWidth(ctx, text, t);
  ctx.prims.push({ type: "text", text, x: x - px * 0.4 - w, y: baseline - t.ascent, w, h: t.ascent + t.descent, baseline, style: t.info, alpha: inh.alpha, ...textTag(ctx, el) });
}

// ---- the document ----------------------------------------------------------------------------

/** `background-clip: text`: the text is drawn in one colour that stands in for the background's. */
function colorClippedText(styles: Map<LiteElement, Computed>): void {
  for (const [el, s] of styles) {
    if (!/text/.test(s["background-clip"] ?? s["-webkit-background-clip"] ?? "")) continue;
    const fill = textFill(s);
    if (!fill) continue;
    const before = s.color;
    const visit = (e: LiteElement) => {
      const own = styles.get(e)!;
      if (own.color !== before) return;
      own.color = cssColor(fill);
      for (const c of e.children) if (c.kind === "element") visit(c);
    };
    visit(el);
  }
}

/** Lays out the whole document at `width` CSS px. */
export function layoutDocument(
  root: LiteElement,
  styles: Map<LiteElement, Computed>,
  m: Measurer,
  width: number,
  images: Map<string, Uint8Array>,
  tagged: boolean,
  limits: Ctx["limits"],
  svgs: Map<string, LiteElement> = new Map(),
): { layout: Layout; warnings: string[] } {
  const ctx: Ctx = {
    m, styles, images, prims: [], avoid: [], breaks: [], paragraphs: [], repeats: [], headings: [], anchors: [],
    warnings: new Set(), keepFrom: null, tags: tagged ? [] : null, tagOf: new Map(), widths: new Map(), collapsed: new Map(), svgs, relayouts: 0, limits,
  };
  colorClippedText(styles);
  for (const [el, s] of [...styles]) if (/table$/.test(s.display ?? "") && s["border-collapse"] === "collapse") collapseBorders(ctx, el, s);
  const r = layoutBox(ctx, root, styles.get(root)!, 0, 0, width, PLAIN, { width, root: true });

  const anchors: Record<string, number> = Object.create(null);
  for (const { id, y } of ctx.anchors) anchors[id] ??= y;
  return {
    layout: {
      // Links to ids the document does not have lead nowhere.
      prims: ctx.prims.filter((p) => p.type !== "link" || p.dest === undefined || p.dest in anchors),
      avoid: ctx.avoid,
      paragraphs: ctx.paragraphs,
      breaks: ctx.breaks.filter((b) => b < r.height - 0.5).sort((a, b) => a - b),
      repeats: ctx.repeats,
      anchors: { ...anchors },
      headings: ctx.headings.sort((a, b) => a.y - b.y),
      ...(ctx.tags ? { tags: ctx.tags } : {}),
      width,
      height: Math.max(1, r.height),
      notes: [],
    },
    warnings: [...ctx.warnings],
  };
}

export { isBlock };
