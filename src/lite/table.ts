/**
 * Tables for the lite engine: `colspan` and `rowspan`, columns sized from their content as browsers
 * size them, both border models, vertical alignment, captions, and a header that repeats on every
 * page the table continues on.
 */

import type { BorderSide, Prim } from "../core/layout-types.js";
import {
  borderWidth,
  colorOf,
  decorationOf,
  edgesOf,
  inheritedBy,
  insertAll,
  lengthOf,
  mark,
  move,
  num,
  type Ctx,
  type Inherited,
  type Mark,
  type Widths,
} from "./context.js";
import { toPx, type Computed } from "./css.js";
import type { LiteElement } from "./html.js";
import { contentWidths, layoutBox, layoutChildren } from "./layout.js";

type Cell = { el: LiteElement; s: Computed; row: number; col: number; colspan: number; rowspan: number };
type Group = { el: LiteElement; s: Computed } | null;
type Row = { el: LiteElement; s: Computed; group: Group; kind: "head" | "body" | "foot"; cells: Cell[] };
type Slots = { rows: Row[]; captions: LiteElement[]; cols: LiteElement[]; columns: number; slots: (Cell | undefined)[][] };
type Grid = Slots & { min: number[]; max: number[]; percent: (number | null)[]; fixed: boolean[]; spacing: number; rowSpacing: number };

const elements = (el: LiteElement) => el.children.filter((c): c is LiteElement => c.kind === "element");
const grids = new WeakMap<Ctx["styles"], Map<LiteElement, Grid>>();

/** The table's cells on their grid. */
function slotsOf(ctx: Ctx, table: LiteElement): Slots {
  const parts: Record<Row["kind"], Row[]> = { head: [], body: [], foot: [] };
  const captions: LiteElement[] = [];
  const cols: LiteElement[] = [];
  const add = (tr: LiteElement, kind: Row["kind"], group: Group) => {
    const rs = ctx.styles.get(tr)!;
    if (rs.display !== "none") parts[kind].push({ el: tr, s: rs, group, kind, cells: [] });
  };
  for (const child of elements(table)) {
    const cs = ctx.styles.get(child)!;
    if (child.tag === "col") cols.push(child);
    else if (child.tag === "colgroup") cols.push(...(elements(child).length ? elements(child) : [child]));
    else if (cs.display === "none") continue;
    else if (child.tag === "caption") captions.push(child);
    else if (cs.display === "table-row") add(child, "body", null);
    else {
      const kind = cs.display === "table-header-group" ? "head" : cs.display === "table-footer-group" ? "foot" : "body";
      for (const tr of elements(child)) add(tr, kind, { el: child, s: cs });
    }
  }
  const rows = [...parts.head, ...parts.body, ...parts.foot];

  // Cells take the next slot not covered by a rowspan from above.
  const slots: (Cell | undefined)[][] = rows.map(() => []);
  let columns = 0;
  rows.forEach((row, r) => {
    let col = 0;
    for (const el of elements(row.el)) {
      const cs = ctx.styles.get(el)!;
      if (cs.display === "none") continue;
      while (slots[r]![col]) col++;
      const colspan = Math.min(1000, Math.max(1, Math.floor(num(el.attrs.colspan, 1))));
      const rowspan = Math.min(rows.length - r, Math.max(1, Math.floor(num(el.attrs.rowspan, 1))));
      const cell: Cell = { el, s: cs, row: r, col, colspan, rowspan };
      row.cells.push(cell);
      for (let dr = 0; dr < rowspan; dr++) for (let dc = 0; dc < colspan; dc++) slots[r + dr]![col + dc] = cell;
      col += colspan;
    }
    columns = Math.max(columns, slots[r]!.length);
  });
  return { rows, captions, cols, columns, slots };
}

type Line = BorderSide & { hidden: boolean };
const KINDS = ["none", "inset", "groove", "outset", "ridge", "dotted", "dashed", "solid", "double"];
const NONE: Line = { w: 0, kind: "none", color: { r: 0, g: 0, b: 0, a: 0 }, hidden: false };

function lineOf(s: Computed | undefined, side: "top" | "right" | "bottom" | "left"): Line {
  if (!s) return NONE;
  const kind = s[`border-${side}-style`] ?? "none";
  return { w: borderWidth(s, side), kind, color: colorOf(s[`border-${side}-color`] ?? "currentcolor", colorOf(s.color ?? "#000")), hidden: kind === "hidden" };
}
/** The border that wins where several meet: the widest, then the most solid, then the first. */
const strongest = (lines: Line[]): Line =>
  lines.find((l) => l.hidden) ?? lines.reduce((a, b) => (b.w > a.w || (b.w === a.w && KINDS.indexOf(b.kind) > KINDS.indexOf(a.kind)) ? b : a), NONE);

/**
 * Settles the shared borders of a `border-collapse: collapse` table before anything is measured.
 * Each border is drawn by one cell, and half its width counts towards the cell on either side; the
 * table keeps the outer halves.
 */
export function collapseBorders(ctx: Ctx, table: LiteElement, s: Computed): void {
  const { rows, columns, slots } = slotsOf(ctx, table);
  if (!columns) return;
  const outer = { top: 0, right: 0, bottom: 0, left: 0 };
  const changed: [LiteElement, Computed][] = [];
  const groupEdge = (r: number, side: "top" | "bottom") => {
    const g = rows[r]!.group;
    const next = rows[side === "top" ? r - 1 : r + 1];
    return g && next?.group?.el !== g.el ? g.s : undefined;
  };
  /** What the cells on one side of a horizontal or vertical line offer. */
  const offer = (cell: Cell, side: "top" | "right" | "bottom" | "left"): Line => {
    const last = cell.row + cell.rowspan - 1;
    const list = [lineOf(cell.s, side)];
    if (side === "top") list.push(lineOf(rows[cell.row]!.s, side), lineOf(groupEdge(cell.row, side), side));
    else if (side === "bottom") list.push(lineOf(rows[last]!.s, side), lineOf(groupEdge(last, side), side));
    else if (side === "left" ? cell.col === 0 : cell.col + cell.colspan === columns) list.push(lineOf(rows[cell.row]!.s, side), lineOf(rows[cell.row]!.group?.s, side));
    return strongest(list);
  };
  const opposite = { top: "bottom", right: "left", bottom: "top", left: "right" } as const;

  for (const row of rows) {
    for (const cell of row.cells) {
      const drawn: BorderSide[] = [];
      const style: Computed = { ...cell.s };
      for (const side of ["top", "right", "bottom", "left"] as const) {
        const vertical = side === "left" || side === "right";
        const beside = side === "top" ? cell.row - 1 : side === "bottom" ? cell.row + cell.rowspan : side === "left" ? cell.col - 1 : cell.col + cell.colspan;
        const neighbours = new Set<Cell>();
        for (let k = 0; k < (vertical ? cell.rowspan : cell.colspan); k++) {
          const n = vertical ? slots[cell.row + k]?.[beside] : slots[beside]?.[cell.col + k];
          if (n) neighbours.add(n);
        }
        const own = offer(cell, side);
        let width = 0;
        let mine: Line = NONE;
        if (neighbours.size) {
          for (const n of neighbours) {
            const theirs = offer(n, opposite[side]);
            // On a tie the upper or left cell draws it.
            const first = side === "bottom" || side === "right";
            const win = strongest(first ? [own, theirs] : [theirs, own]);
            if (!win.hidden) width = Math.max(width, win.w);
            if (win === own && win.w >= mine.w) mine = own;
          }
        } else {
          mine = strongest([own, ...(beside < 0 || beside >= (vertical ? columns : rows.length) ? [lineOf(s, side)] : [])]);
          width = mine.hidden ? 0 : mine.w;
          outer[side] = Math.max(outer[side], width / 2);
        }
        drawn.push(mine.hidden ? NONE : mine);
        style[`border-${side}-width`] = `${width / 2}px`;
        style[`border-${side}-style`] = "solid";
        style[`border-${side}-color`] = "transparent";
      }
      ctx.collapsed.set(cell.el, drawn);
      changed.push([cell.el, style]);
    }
  }
  for (const [el, style] of changed) ctx.styles.set(el, style);
  const own: Computed = { ...s };
  for (const side of ["top", "right", "bottom", "left"] as const) {
    own[`border-${side}-width`] = `${outer[side]}px`;
    own[`border-${side}-style`] = "solid";
    own[`border-${side}-color`] = "transparent";
    own[`padding-${side}`] = "0";
  }
  ctx.styles.set(table, own);
}

/** The grid, and what each column wants. */
function gridOf(ctx: Ctx, table: LiteElement, s: Computed): Grid {
  let cache = grids.get(ctx.styles);
  if (!cache) grids.set(ctx.styles, (cache = new Map()));
  const hit = cache.get(table);
  if (hit) return hit;
  const parts = slotsOf(ctx, table);
  const { rows, cols, columns } = parts;

  const min = new Array<number>(columns).fill(0);
  const max = new Array<number>(columns).fill(0);
  const percent = new Array<number | null>(columns).fill(null);
  const fixed = new Array<boolean>(columns).fill(false);
  /** An explicit width: a share of the table, or a length. */
  const explicit = (cs: Computed, col: number, pad: number) => {
    const w = cs.width;
    if (!w || w === "auto") return;
    if (/^[\d.]+%$/.test(w)) {
      percent[col] = Math.max(percent[col] ?? 0, parseFloat(w) / 100);
      return;
    }
    const px = lengthOf(cs, "width", null);
    if (px === null) return;
    max[col] = Math.max(fixed[col] ? max[col]! : 0, min[col]!, px + pad);
    fixed[col] = true;
  };
  let at = 0;
  for (const col of cols) {
    for (let k = 0; k < Math.max(1, num(col.attrs.span, 1)) && at < columns; k++) explicit(ctx.styles.get(col)!, at++, 0);
  }
  const spanning: Cell[] = [];
  for (const row of rows) {
    for (const cell of row.cells) {
      if (cell.colspan > 1) {
        spanning.push(cell);
        continue;
      }
      const pad = edgesOf(cell.s, null).h;
      const w = contentWidths(ctx, cell.el, cell.s);
      const c = cell.col;
      min[c] = Math.max(min[c]!, w.min + pad);
      if (!fixed[c]) max[c] = Math.max(max[c]!, w.max + pad);
      explicit(cell.s, c, cell.s["box-sizing"] === "border-box" ? 0 : pad);
      max[c] = Math.max(max[c]!, min[c]!);
    }
  }
  const gaps = (s["border-spacing"] ?? "2px").split(/\s+/).map((v) => toPx(v, 16) ?? 0);
  const [spacing, rowSpacing] = s["border-collapse"] === "collapse" ? [0, 0] : [gaps[0]!, gaps[1] ?? gaps[0]!];
  // A cell across several columns widens them when they are too narrow for it together.
  for (const cell of spanning.sort((a, b) => a.colspan - b.colspan)) {
    const pad = edgesOf(cell.s, null).h;
    const w = contentWidths(ctx, cell.el, cell.s);
    const inside = Array.from({ length: cell.colspan }, (_, k) => cell.col + k);
    const gaps = spacing * (cell.colspan - 1);
    const grow = (list: number[], want: number) => {
      const have = inside.reduce((a, c) => a + list[c]!, 0) + gaps;
      if (want <= have) return;
      const flexible = inside.filter((c) => !fixed[c]);
      const targets = flexible.length ? flexible : inside;
      const total = targets.reduce((a, c) => a + max[c]!, 0);
      for (const c of targets) list[c]! += (want - have) * (total ? max[c]! / total : 1 / targets.length);
    };
    grow(max, w.max + pad);
    grow(min, w.min + pad);
    for (const c of inside) max[c] = Math.max(max[c]!, min[c]!);
  }
  const grid = { ...parts, min, max, percent, fixed, spacing, rowSpacing };
  cache.set(table, grid);
  return grid;
}

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

export function tableWidths(ctx: Ctx, table: LiteElement, s: Computed): Widths {
  const g = gridOf(ctx, table, s);
  const gaps = g.columns ? g.spacing * (g.columns + 1) : 0;
  let max = sum(g.max);
  // Wide enough that a column given 20% of the table has room for its content.
  g.percent.forEach((p, c) => {
    if (p) max = Math.max(max, Math.min(100000, g.max[c]! / p));
  });
  return { min: sum(g.min) + gaps, max: max + gaps };
}

/** Column widths that fill `room` exactly. */
function columnWidths(g: Grid, room: number): number[] {
  const { min, columns } = g;
  if (!columns) return [];
  const max = g.max.map((w, c) => (g.percent[c] !== null ? Math.max(min[c]!, g.percent[c]! * room) : w));
  const firm = max.map((_, c) => g.fixed[c]! || g.percent[c] !== null);
  const sumMin = sum(min);
  if (sumMin >= room) return min.map((w) => (w * room) / (sumMin || 1));
  /** Between `lo` and `hi` for the columns `which`, so that everything adds up to `room`. */
  const between = (base: number[], which: (c: number) => boolean) => {
    const spare = room - sum(base);
    const wants = base.map((w, c) => (which(c) ? max[c]! - w : 0));
    const total = sum(wants);
    return total <= spare ? base.map((w, c) => w + wants[c]!) : base.map((w, c) => w + (wants[c]! * spare) / total);
  };
  // Columns given a width get it first; the others share what is left.
  const widths = between(between([...min], (c) => firm[c]!), (c) => !firm[c]);
  const spare = room - sum(widths);
  if (spare <= 0.001) return widths;
  // A table wider than its content: the rest goes to columns without a width, by their size.
  const targets = widths.map((_, c) => c).filter((c) => !firm[c]);
  const list = targets.length ? targets : widths.map((_, c) => c);
  const total = list.reduce((a, c) => a + widths[c]!, 0);
  for (const c of list) widths[c]! += total ? (spare * widths[c]!) / total : spare / list.length;
  return widths;
}

const NO_BORDERS: Computed = { "border-top-style": "none", "border-right-style": "none", "border-bottom-style": "none", "border-left-style": "none" };

/** Lays out the rows in a content box at (x, y), `width` wide. */
export function layoutTable(ctx: Ctx, table: LiteElement, s: Computed, x: number, y: number, width: number, inh: Inherited, atLeast: number | null = null): { height: number; baseline: number | null } {
  const g = gridOf(ctx, table, s);
  const { rows, columns, spacing, rowSpacing } = g;
  const shared = s["border-collapse"] === "collapse";
  let top = y;
  for (const c of g.captions) {
    const cs = ctx.styles.get(c)!;
    const r = layoutBox(ctx, c, cs, x, top, width, inh, { root: true });
    top += r.height + r.marginBottom;
  }
  if (!rows.length || !columns) return { height: top - y, baseline: null };

  const widths = columnWidths(g, Math.max(0, width - spacing * (columns + 1)));
  const colX: number[] = [];
  let cx = x + spacing;
  for (const w of widths) {
    colX.push(cx);
    cx += w + spacing;
  }
  const right = cx;

  // First every cell on its own, as if its row were at 0: how tall each is decides the rows.
  const keepFrom = ctx.keepFrom;
  ctx.keepFrom = null;
  type Placed = { cell: Cell; from: Mark; to: Mark; h: number; want: number; x: number; w: number; baseline: number | null; inh: Inherited };
  const placed: Placed[] = [];
  const heights = rows.map((r) => lengthOf(r.s, "height", null) ?? 0);
  const rowMarks: number[] = [];
  rows.forEach((row, r) => {
    const rowInh = inheritedBy(row.el, row.s, inh);
    rowMarks.push(ctx.prims.length);
    const start = mark(ctx);
    const mine: Placed[] = [];
    for (const cell of row.cells) {
      const last = cell.col + cell.colspan - 1;
      const w = colX[last]! + widths[last]! - colX[cell.col]!;
      const e = edgesOf(cell.s, width);
      const from = mark(ctx);
      const cellInh = inheritedBy(cell.el, cell.s, rowInh);
      if (cell.el.attrs.id) ctx.anchors.push({ id: cell.el.attrs.id, y: 0 });
      const c = layoutChildren(ctx, cell.el, cell.s, colX[cell.col]! + e.bl + e.pl, e.bt + e.pt, Math.max(0, w - e.h), cellInh);
      ctx.keepFrom = null;
      const own = lengthOf(cell.s, "height", null) ?? 0;
      const h = c.height + Math.max(0, c.trailing) + e.v;
      const want = Math.max(h, cell.s["box-sizing"] === "border-box" ? own : own && own + e.v);
      if (cell.rowspan === 1) heights[r] = Math.max(heights[r]!, want);
      mine.push({ cell, from, to: mark(ctx), h, want, x: colX[cell.col]!, w, baseline: c.baseline, inh: cellInh });
    }
    // A row that stays whole needs no finer rules for its lines.
    if (heights[r]! <= WHOLE_ROW && row.cells.every((c) => c.rowspan === 1)) {
      ctx.avoid.length = start.avoid;
      ctx.paragraphs.length = start.paragraphs;
      for (const p of mine) {
        p.from.avoid = p.to.avoid = start.avoid;
        p.from.paragraphs = p.to.paragraphs = start.paragraphs;
      }
    }
    placed.push(...mine);
  });
  // A cell across rows makes them taller, by their share, when they are too short for it.
  for (const p of placed) {
    const { row: r, rowspan } = p.cell;
    if (rowspan === 1) continue;
    const have = sum(heights.slice(r, r + rowspan));
    const missing = p.want - have - rowSpacing * (rowspan - 1);
    if (missing <= 0) continue;
    for (let k = r; k < r + rowspan; k++) heights[k]! += have ? (missing * heights[k]!) / have : missing / rowspan;
  }

  // A table taller than its rows makes them taller, the body's before the others.
  const extra = (atLeast ?? 0) - (top - y) - sum(heights) - rowSpacing * (rows.length + 1);
  if (extra > 0) {
    const body = rows.map((_, r) => r).filter((r) => rows[r]!.kind === "body");
    const grow = body.length ? body : rows.map((_, r) => r);
    const total = grow.reduce((a, r) => a + heights[r]!, 0);
    for (const r of grow) heights[r]! += total ? (extra * heights[r]!) / total : extra / grow.length;
  }

  const tops: number[] = [];
  let cursor = top + rowSpacing;
  for (const h of heights) {
    tops.push(cursor);
    cursor += h + rowSpacing;
  }
  const bottom = cursor;

  // Then each cell in its row, with the backgrounds and borders of rows and cells under them.
  const inserts: { at: number; prims: Prim[] }[] = [];
  let baseline: number | null = null;
  rows.forEach((row, r) => {
    // Only backgrounds: a row's borders show where they are shared, and then its cells draw them.
    const prims: Prim[] = [row.group?.s, row.s].flatMap((st) =>
      st ? decorationOf(ctx, { ...st, ...NO_BORDERS }, x + spacing, tops[r]!, right - x - spacing * 2, heights[r]!, inh.alpha) : [],
    );
    inserts.push({ at: rowMarks[r]!, prims });
    if (row.el.attrs.id) ctx.anchors.push({ id: row.el.attrs.id, y: tops[r]! });
  });
  for (const p of placed) {
    const { cell } = p;
    const row = rows[cell.row]!;
    const lastRow = cell.row + cell.rowspan - 1;
    const h = tops[lastRow]! + heights[lastRow]! - tops[cell.row]!;
    const va = cell.s["vertical-align"] ?? row.s["vertical-align"] ?? row.group?.s["vertical-align"] ?? "middle";
    const drop = va === "middle" ? (h - p.h) / 2 : va === "bottom" ? h - p.h : 0;
    move(ctx, p.from, p.to, 0, tops[cell.row]! + drop);
    if (cell.row === 0 && p.baseline !== null) baseline ??= p.baseline + tops[0]! + drop;
    if (!shared && cell.s["empty-cells"] === "hide" && p.from.prims === p.to.prims) continue;
    const prims = decorationOf(ctx, cell.s, p.x, tops[cell.row]!, p.w, h, p.inh.alpha);
    const sides = ctx.collapsed.get(cell.el);
    if (sides?.some((b) => b.w > 0 && b.color.a > 0)) {
      // At the table's edges a border reaches over the half that belongs to the table.
      const e = edgesOf(cell.s, width);
      const l = cell.col === 0 ? e.bl : 0, t = cell.row === 0 ? e.bt : 0;
      const r = cell.col + cell.colspan === columns ? e.br : 0, b = lastRow === rows.length - 1 ? e.bb : 0;
      prims.push({ type: "border", x: p.x - l, y: tops[cell.row]! - t, w: p.w + l + r, h: h + t + b, radii: null, alpha: p.inh.alpha, sides });
    }
    inserts.push({ at: p.from.prims, prims });
  }
  insertAll(ctx, inserts);

  rows.forEach((row, r) => {
    if (heights[r]! <= WHOLE_ROW) {
      // With the rows a rowspan ties it to.
      const span = Math.max(1, ...row.cells.map((c) => c.rowspan));
      const end = tops[r + span - 1]! + heights[r + span - 1]!;
      ctx.avoid.push({ top: tops[r]!, bottom: end - tops[r]! <= WHOLE_ROW ? end : tops[r]! + heights[r]! });
    }
    if (/^avoid/.test(row.s["break-after"] ?? "") && r + 1 < rows.length) ctx.avoid.push({ top: tops[r]!, bottom: tops[r + 1]! + heights[r + 1]!, keep: true });
    if (/^(page|always)$/.test(row.s["break-before"] ?? "")) ctx.breaks.push(tops[r]!);
    if (/^(page|always)$/.test(row.s["break-after"] ?? "")) ctx.breaks.push(tops[r]! + heights[r]!);
  });
  const heads = rows.filter((r) => r.kind === "head").length;
  const firstBody = Math.min(heads, rows.length - 1);
  const lead = tops[firstBody]! + Math.min(heights[firstBody]!, WHOLE_ROW);
  // The header stays with the first row, and a heading before the table with both.
  if (heads) ctx.avoid.push({ top, bottom: lead, keep: true });
  if (keepFrom !== null) ctx.avoid.push({ top: keepFrom, bottom: lead, keep: true });
  if (heads && heads < rows.length) {
    ctx.repeats.push({ top, bottom, headTop: tops[0]! - (shared ? num(s["border-top-width"]) : 0), headBottom: tops[heads - 1]! + heights[heads - 1]! });
  }
  return { height: bottom - y, baseline };
}

/** Rows up to this tall (CSS px) move to the next page whole; taller ones may be split between lines. */
const WHOLE_ROW = 400;
