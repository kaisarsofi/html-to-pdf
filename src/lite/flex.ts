/**
 * Flexbox for the lite engine, as documents use it: rows and columns, wrapping, `gap`, growing and
 * shrinking, `justify-content`, `align-items` / `align-self` and auto margins.
 */

import {
  edgesOf,
  lengthOf,
  mark,
  move,
  num,
  type Ctx,
  type Inherited,
  type Mark,
  type Widths,
} from "./context.js";
import type { Computed } from "./css.js";
import type { LiteElement } from "./html.js";
import { flowChildren, layoutBox, outerWidths } from "./layout.js";

type Child = { el: LiteElement; s: Computed };

const INHERITED = /^(--|color$|font-|line-height|letter-|word-|text-(align|transform|indent)|white-space|visibility|direction|list-)/;
const anonymous = new WeakMap<LiteElement, Child[]>();

/** The items: element children, and each run of bare text as one of its own. */
function itemsOf(ctx: Ctx, el: LiteElement): Child[] {
  const hit = anonymous.get(el);
  if (hit) return hit;
  const own = ctx.styles.get(el)!;
  const out: Child[] = [];
  for (const child of flowChildren(ctx, el)) {
    if (child.kind === "text") {
      if (!child.text.trim()) continue;
      const item: LiteElement = { kind: "element", tag: "div", attrs: Object.create(null), children: [child], parent: el };
      const s: Computed = { ...Object.fromEntries(Object.entries(own).filter(([k]) => INHERITED.test(k))), display: "block" };
      ctx.styles.set(item, s);
      out.push({ el: item, s });
      continue;
    }
    let s = ctx.styles.get(child)!;
    let item = child;
    if (child.tag === "img") {
      // An image is an item by itself: held in a box, so that it is laid out like any other.
      const { "margin-left": ml, "margin-right": mr, "flex-grow": grow, "flex-shrink": shrink, "align-self": self } = s;
      item = { kind: "element", tag: "div", attrs: Object.create(null), children: [child], parent: el };
      const image = { ...s, "vertical-align": "bottom", ...(ml === "auto" ? { "margin-left": "0" } : {}), ...(mr === "auto" ? { "margin-right": "0" } : {}) };
      ctx.styles.set(child, image);
      s = {
        display: "block", "font-size": "0px", "line-height": "0", color: "#000",
        ...(ml === "auto" ? { "margin-left": ml } : {}), ...(mr === "auto" ? { "margin-right": mr } : {}),
        ...(grow ? { "flex-grow": grow } : {}), "flex-shrink": shrink ?? "0", "align-self": self && self !== "stretch" ? self : "auto",
        ...(s.order ? { order: s.order } : {}),
      };
      ctx.styles.set(item, s);
    } else if (/^inline/.test(s.display ?? "inline")) {
      s = { ...s, display: s.display === "inline-flex" ? "flex" : s.display === "inline-table" ? "table" : "block" };
      ctx.styles.set(child, s);
    }
    out.push({ el: item, s });
  }
  out.sort((a, b) => num(a.s.order) - num(b.s.order));
  anonymous.set(el, out);
  return out;
}

const isColumn = (s: Computed) => (s["flex-direction"] ?? "row").startsWith("column");

export function flexWidths(ctx: Ctx, el: LiteElement, s: Computed): Widths {
  const items = itemsOf(ctx, el).map((i) => outerWidths(ctx, i.el, i.s, null));
  if (!items.length) return { min: 0, max: 0 };
  const widest = (k: keyof Widths) => Math.max(...items.map((w) => w[k]));
  if (isColumn(s)) return { min: widest("min"), max: widest("max") };
  const gaps = (lengthOf(s, "column-gap", null) ?? 0) * (items.length - 1);
  const total = (k: keyof Widths) => items.reduce((a, w) => a + w[k], 0) + gaps;
  return { min: /^wrap/.test(s["flex-wrap"] ?? "") ? widest("min") : total("min"), max: total("max") };
}

export function layoutFlex(ctx: Ctx, el: LiteElement, s: Computed, x: number, y: number, width: number, inh: Inherited): { height: number; baseline: number | null } {
  const items = [...itemsOf(ctx, el)];
  if (/reverse$/.test(s["flex-direction"] ?? "")) {
    items.reverse();
    // The start of a reversed row is its right end.
    const j = s["justify-content"] ?? "flex-start";
    if (!isColumn(s)) s = { ...s, "justify-content": /^(flex-start|normal)$/.test(j) ? "end" : j === "flex-end" ? "start" : j };
  }
  return isColumn(s) ? column(ctx, items, s, x, y, width, inh) : row(ctx, items, s, x, y, width, inh);
}

const alignOf = (item: Computed, parent: Computed): string => {
  const self = item["align-self"];
  return (self && self !== "auto" ? self : (parent["align-items"] ?? "stretch")).replace("flex-", "").replace("normal", "stretch");
};

type Item = Child & { e: ReturnType<typeof edgesOf>; basis: number; min: number; max: number; w: number };

function row(ctx: Ctx, children: Child[], s: Computed, x: number, y: number, width: number, inh: Inherited) {
  const gap = lengthOf(s, "column-gap", width) ?? 0;
  const items = children.map(({ el, s: cs }): Item => {
    const e = edgesOf(cs, width);
    const inset = cs["box-sizing"] === "border-box";
    const own = (k: string) => {
      const v = lengthOf(cs, k, width);
      return v === null ? null : inset ? Math.max(v, e.h) : v + e.h;
    };
    const natural = outerWidths(ctx, el, cs, width);
    const narrow = outerWidths(ctx, el, { ...cs, width: "auto", "min-width": "auto" }, width).min - e.ml - e.mr;
    const max = own("max-width") ?? Infinity;
    const basis = own("flex-basis") ?? natural.max - e.ml - e.mr;
    const min = own("min-width") ?? Math.min(narrow, own("width") ?? Infinity, max);
    return { el, s: cs, e, basis, min, max, w: Math.max(min, Math.min(max, basis)) };
  });

  const outer = (it: Item) => it.w + it.e.ml + it.e.mr;
  const lines: Item[][] = [[]];
  let used = 0;
  for (const it of items) {
    let line = lines[lines.length - 1]!;
    if (/^wrap/.test(s["flex-wrap"] ?? "") && line.length && used + gap + outer(it) > width + 0.01) {
      lines.push((line = []));
      used = 0;
    }
    used += (line.length ? gap : 0) + outer(it);
    line.push(it);
  }

  const rowGap = lengthOf(s, "row-gap", null) ?? 0;
  let cursor = y;
  let baseline: number | null = null;
  lines.forEach((line, n) => {
    if (!line.length) return;
    if (n) cursor += rowGap;
    const spare = () => width - line.reduce((a, it) => a + outer(it), 0) - gap * (line.length - 1);

    // Share out the room left, or the room missing, from the items' own sizes; one that hits its
    // limit is fixed there, and the others share again.
    const growing = spare() > 0;
    const weight = (it: Item) => (growing ? num(it.s["flex-grow"]) : num(it.s["flex-shrink"], 1) * it.basis);
    let open = line.filter((it) => {
      const flexes = weight(it) > 0 && (growing ? it.basis <= it.w : it.basis >= it.w);
      if (flexes) it.w = it.basis;
      return flexes;
    });
    while (open.length) {
      for (const it of open) it.w = it.basis;
      const total = open.reduce((a, it) => a + weight(it), 0);
      const free = spare() * (growing ? Math.min(1, total) : 1);
      let over = 0;
      for (const it of open) {
        const want = it.basis + (free * weight(it)) / total;
        it.w = Math.max(0, it.min, Math.min(it.max, want));
        over += it.w - want;
      }
      if (Math.abs(over) < 0.001) break;
      const stuck = open.filter((it) => {
        const want = it.basis + (free * weight(it)) / total;
        return over > 0 ? it.w > want + 0.0001 : it.w < want - 0.0001;
      });
      if (!stuck.length) break;
      open = open.filter((it) => !stuck.includes(it));
    }

    // Each item where the line starts, to learn the line's height.
    const keepFrom = ctx.keepFrom;
    const done: { it: Item; from: Mark; to: Mark; h: number; baseline: number | null }[] = [];
    for (const it of line) {
      ctx.keepFrom = null;
      const from = mark(ctx);
      const r = layoutBox(ctx, it.el, it.s, 0, cursor + it.e.mt, width, inh, { width: it.w, root: true });
      done.push({ it, from, to: mark(ctx), h: r.height, baseline: r.baseline });
    }
    ctx.keepFrom = null;
    const ascent = Math.max(0, ...done.filter((d) => alignOf(d.it.s, s) === "baseline").map((d) => (d.baseline ?? cursor + d.h) - cursor));
    const drops = done.map((d) => (alignOf(d.it.s, s) === "baseline" ? ascent - ((d.baseline ?? cursor + d.h) - cursor) : 0));
    let height = Math.max(...done.map((d, i) => d.h + d.it.e.mt + d.it.e.mb + drops[i]!));
    if (lines.length === 1) height = Math.max(height, lengthOf(s, "height", null) ?? 0, lengthOf(s, "min-height", null) ?? 0);

    const free = Math.max(0, spare());
    const autos = line.reduce((a, it) => a + Number(it.s["margin-left"] === "auto") + Number(it.s["margin-right"] === "auto"), 0);
    const justify = (s["justify-content"] ?? "start").replace("flex-", "");
    let cx = x;
    let between = 0;
    if (!autos) {
      if (justify === "end" || justify === "right") cx += free;
      else if (justify === "center") cx += free / 2;
      else if (justify === "space-between" && line.length > 1) between = free / (line.length - 1);
      else if (justify === "space-around") cx += (between = free / line.length) / 2;
      else if (justify === "space-evenly") cx += between = free / (line.length + 1);
    }
    done.forEach((d, i) => {
      const { it } = d;
      if (it.s["margin-left"] === "auto") cx += free / autos;
      const align = alignOf(it.s, s);
      const room = height - d.h - it.e.mt - it.e.mb;
      move(ctx, d.from, d.to, cx, align === "center" ? room / 2 : align === "end" ? room : drops[i]!);
      if (align === "stretch" && room > 0 && lengthOf(it.s, "height", null) === null) stretch(ctx, d, cx + it.e.ml, cursor + it.e.mt, d.h + room);
      if (baseline === null && d.baseline !== null) baseline = d.baseline + (align === "center" ? room / 2 : align === "end" ? room : drops[i]!);
      cx += outer(it) + gap + between;
      if (it.s["margin-right"] === "auto") cx += free / autos;
    });
    // A heading above stays with the row; a short row stays whole.
    if (keepFrom !== null) ctx.avoid.push({ top: keepFrom, bottom: cursor + Math.min(height, 200), keep: true });
    if (height <= 200) ctx.avoid.push({ top: cursor, bottom: cursor + height });
    cursor += height;
  });
  return { height: cursor - y, baseline };
}

/** A stretched item's background and border, made as tall as its line. */
function stretch(ctx: Ctx, d: { from: Mark; to: Mark; h: number }, x: number, y: number, h: number): void {
  for (let i = d.from.prims; i < Math.min(d.to.prims, d.from.prims + 2); i++) {
    const p = ctx.prims[i]!;
    if ((p.type === "rect" || p.type === "border") && Math.abs(p.x - x) < 0.01 && Math.abs(p.y - y) < 0.01 && Math.abs(p.h - d.h) < 0.01) p.h = h;
  }
}

function column(ctx: Ctx, items: Child[], s: Computed, x: number, y: number, width: number, inh: Inherited) {
  const gap = lengthOf(s, "row-gap", null) ?? 0;
  let cursor = y;
  let baseline: number | null = null;
  items.forEach(({ el, s: cs }, i) => {
    if (i) cursor += gap;
    const e = edgesOf(cs, width);
    const align = alignOf(cs, s);
    const autoL = cs["margin-left"] === "auto", autoR = cs["margin-right"] === "auto";
    const loose = align !== "stretch" || autoL || autoR;
    const w = loose || lengthOf(cs, "width", width) !== null ? Math.min(width, outerWidths(ctx, el, cs, width).max) - e.ml - e.mr : Math.min(width - e.ml - e.mr, lengthOf(cs, "max-width", width) ?? Infinity);
    const free = width - w - e.ml - e.mr;
    const dx = autoL ? (autoR ? free / 2 : free) : align === "center" ? free / 2 : align === "end" ? free : 0;
    const r = layoutBox(ctx, el, cs, x + dx, cursor + e.mt, width, inh, { width: w, root: true });
    baseline ??= r.baseline;
    cursor += e.mt + r.height + e.mb;
  });
  return { height: cursor - y, baseline };
}
