/**
 * Flexbox for the lite engine, as documents use it: rows and columns, wrapping, `gap`, growing and
 * shrinking, `justify-content`, `align-items` / `align-self` and auto margins.
 */

import {
  edgesOf,
  isReplaced,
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
import { blockified } from "./inline.js";
import { flowChildren, layoutBox, outerWidths } from "./layout.js";

export type Child = { el: LiteElement; s: Computed };

const INHERITED = /^(--|color$|font-|line-height|letter-|word-|text-(align|transform|indent)|white-space|visibility|direction|list-)/;
const anonymous = new WeakMap<LiteElement, Child[]>();

/** The items: element children, and each run of bare text as one of its own. */
export function itemsOf(ctx: Ctx, el: LiteElement): Child[] {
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
    if (isReplaced(child)) {
      // An image is an item by itself: held in a box, so that it is laid out like any other.
      const { "margin-left": ml, "margin-right": mr, "flex-grow": grow, "flex-shrink": shrink, "align-self": self } = s;
      item = { kind: "element", tag: "div", attrs: Object.create(null), children: [child], parent: el };
      const image = { ...s, "vertical-align": "bottom", ...(ml === "auto" ? { "margin-left": "0" } : {}), ...(mr === "auto" ? { "margin-right": "0" } : {}) };
      ctx.styles.set(child, image);
      s = {
        display: "block", "font-size": "0px", "line-height": "0", color: "#000",
        ...(ml === "auto" ? { "margin-left": ml } : {}), ...(mr === "auto" ? { "margin-right": mr } : {}),
        ...(grow ? { "flex-grow": grow } : {}), "flex-shrink": shrink ?? "0", "align-self": self && self !== "stretch" ? self : "auto",
        ...Object.fromEntries(Object.entries(s).filter(([k]) => /^(order|justify-self|grid-(row|column)-(start|end))$/.test(k))),
      };
      ctx.styles.set(item, s);
    } else if (/^inline/.test(s.display ?? "inline")) {
      s = { ...s, display: blockified(s.display) };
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

export function layoutFlex(ctx: Ctx, el: LiteElement, s: Computed, x: number, y: number, width: number, inh: Inherited, height: number | null): { height: number; baseline: number | null } {
  const items = [...itemsOf(ctx, el)];
  if (/reverse$/.test(s["flex-direction"] ?? "")) {
    items.reverse();
    // The start of a reversed row is its right end.
    const j = s["justify-content"] ?? "flex-start";
    if (!isColumn(s)) s = { ...s, "justify-content": /^(flex-start|normal)$/.test(j) ? "end" : j === "flex-end" ? "start" : j };
  }
  return isColumn(s) ? column(ctx, items, s, x, y, width, inh, height) : row(ctx, items, s, x, y, width, inh, height);
}

export const alignOf = (item: Computed, parent: Computed): string => {
  const self = item["align-self"];
  return (self && self !== "auto" ? self : (parent["align-items"] ?? "stretch")).replace("flex-", "").replace("normal", "stretch");
};

/** An item laid out, whose background waits until it is known how tall it is stretched. */
export type Laid = {
  from: Mark;
  to: Mark;
  h: number;
  baseline: number | null;
  /** a flex or grid container or a table, which lays out what is in it by its height */
  nested: boolean;
  /**
   * Draws the background at the final height. `shift` is how many operations the items before it
   * have added so; returns that with its own.
   */
  finish(height: number, shift: number): number;
};

export function placeItem(ctx: Ctx, item: Child, x: number, y: number, containing: number, inh: Inherited, width: number, height: number | null): Laid {
  const from = mark(ctx);
  const r = layoutBox(ctx, item.el, item.s, x, y, containing, inh, { width, root: true, defer: true, ...(height !== null ? { height } : {}) });
  const to = mark(ctx);
  return {
    from, to, h: r.height, baseline: r.baseline, nested: /^(flex|grid|table)$/.test(item.s.display ?? ""),
    finish(h, shift) {
      const added = r.decorate!(h, shift);
      from.prims += shift;
      to.prims += shift + added;
      return shift + added;
    },
  };
}

/** Forgets everything recorded since `m`. */
export function rollback(ctx: Ctx, m: Mark): void {
  ctx.prims.length = m.prims;
  ctx.avoid.length = m.avoid;
  ctx.paragraphs.length = m.paragraphs;
  ctx.breaks.length = m.breaks;
  ctx.headings.length = m.headings;
  ctx.anchors.length = m.anchors;
  ctx.repeats.length = m.repeats;
}

type Item = Child & { e: ReturnType<typeof edgesOf>; basis: number; min: number; max: number; w: number };

function row(ctx: Ctx, children: Child[], s: Computed, x: number, y: number, width: number, inh: Inherited, atLeast: number | null) {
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
    const lineStart = mark(ctx);
    const lay = (heights: (number | null)[]) =>
      line.map((it, i) => {
        ctx.keepFrom = null;
        return { it, ...placeItem(ctx, it, 0, cursor + it.e.mt, width, inh, it.w, heights[i]!) };
      });
    let done = lay(line.map(() => null));
    ctx.keepFrom = null;
    let drops: number[] = [];
    const measure = () => {
      const ascent = Math.max(0, ...done.filter((d) => alignOf(d.it.s, s) === "baseline").map((d) => (d.baseline ?? cursor + d.h) - cursor));
      drops = done.map((d) => (alignOf(d.it.s, s) === "baseline" ? ascent - ((d.baseline ?? cursor + d.h) - cursor) : 0));
      const tallest = Math.max(...done.map((d, i) => d.h + d.it.e.mt + d.it.e.mb + drops[i]!));
      return lines.length === 1 ? Math.max(tallest, atLeast ?? 0) : tallest;
    };
    let height = measure();
    const stretches = (it: Item) => alignOf(it.s, s) === "stretch" && lengthOf(it.s, "height", null) === null && it.s["margin-top"] !== "auto" && it.s["margin-bottom"] !== "auto";
    const roomOf = (it: Item) => height - it.e.mt - it.e.mb;
    if (ctx.relayouts < 4 && done.some((d) => d.nested && stretches(d.it) && roomOf(d.it) > d.h + 0.5)) {
      // Flex and grid items use the height they are stretched to: laid out again, now that it is known.
      const to = done.map((d) => (d.nested && stretches(d.it) ? roomOf(d.it) : null));
      rollback(ctx, lineStart);
      ctx.relayouts++;
      done = lay(to);
      ctx.relayouts--;
      height = measure();
    }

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
    let shift = 0;
    done.forEach((d, i) => {
      const { it } = d;
      if (it.s["margin-left"] === "auto") cx += free / autos;
      const align = alignOf(it.s, s);
      const room = roomOf(it) - d.h;
      const [autoT, autoB] = [it.s["margin-top"] === "auto", it.s["margin-bottom"] === "auto"];
      const drop = autoT ? (autoB ? room / 2 : room) : autoB ? 0 : align === "center" ? room / 2 : align === "end" ? room : drops[i]!;
      shift = d.finish(stretches(it) ? Math.max(d.h, roomOf(it)) : d.h, shift);
      move(ctx, d.from, d.to, cx, drop);
      if (baseline === null && d.baseline !== null) baseline = d.baseline + drop;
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

function column(ctx: Ctx, items: Child[], s: Computed, x: number, y: number, width: number, inh: Inherited, atLeast: number | null) {
  const gap = lengthOf(s, "row-gap", null) ?? 0;
  let cursor = y;
  const done = items.map((item, i) => {
    const { el, s: cs } = item;
    if (i) cursor += gap;
    const e = edgesOf(cs, width);
    const align = alignOf(cs, s);
    const autoL = cs["margin-left"] === "auto", autoR = cs["margin-right"] === "auto";
    const loose = align !== "stretch" || autoL || autoR;
    const w = loose || lengthOf(cs, "width", width) !== null ? Math.min(width, outerWidths(ctx, el, cs, width).max) - e.ml - e.mr : Math.min(width - e.ml - e.mr, lengthOf(cs, "max-width", width) ?? Infinity);
    const free = width - w - e.ml - e.mr;
    const dx = autoL ? (autoR ? free / 2 : free) : align === "center" ? free / 2 : align === "end" ? free : 0;
    const d = placeItem(ctx, item, x + dx, cursor + e.mt, width, inh, w, null);
    cursor += e.mt + d.h + e.mb;
    return { ...d, s: cs };
  });

  // Room left in a taller column: to items that grow, to auto margins, or as `justify-content` says.
  const free = Math.max(0, (atLeast ?? 0) - (cursor - y));
  const growth = done.reduce((a, d) => a + num(d.s["flex-grow"]), 0);
  const autos = done.reduce((a, d) => a + Number(d.s["margin-top"] === "auto") + Number(d.s["margin-bottom"] === "auto"), 0);
  const justify = (s["justify-content"] ?? "start").replace("flex-", "");
  const n = done.length;
  let at = 0;
  let between = 0;
  if (!growth && !autos && free) {
    if (justify === "end") at = free;
    else if (justify === "center") at = free / 2;
    else if (justify === "space-between" && n > 1) between = free / (n - 1);
    else if (justify === "space-around") at = (between = free / n) / 2;
    else if (justify === "space-evenly") at = between = free / (n + 1);
  }
  let baseline: number | null = null;
  let shift = 0;
  for (const d of done) {
    const extra = growth ? (free * num(d.s["flex-grow"])) / Math.max(1, growth) : 0;
    if (!growth && d.s["margin-top"] === "auto") at += free / autos;
    shift = d.finish(d.h + extra, shift);
    move(ctx, d.from, d.to, 0, at);
    if (d.baseline !== null) baseline ??= d.baseline + at;
    at += extra + between;
    if (!growth && d.s["margin-bottom"] === "auto") at += free / autos;
  }
  return { height: Math.max(cursor - y, atLeast ?? 0), baseline };
}
