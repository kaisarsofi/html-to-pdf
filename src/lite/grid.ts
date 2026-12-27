/**
 * CSS grid for the lite engine: `grid-template-columns` / `-rows` / `-areas` with lengths, `%`, `fr`,
 * `auto`, `min-content`, `max-content`, `minmax()`, `fit-content()` and `repeat()`; placement by line,
 * `span`, name and automatic flow; gaps; and alignment of items and tracks.
 */

import { edgesOf, lengthOf, mark, move, num, type Ctx, type Inherited, type Widths } from "./context.js";
import { splitOutside, toPx, type Computed } from "./css.js";
import { alignOf, itemsOf, placeItem, rollback, type Child, type Laid } from "./flex.js";
import type { LiteElement } from "./html.js";
import { outerWidths } from "./layout.js";

type Size = number | "auto" | "min" | "max";
/** `flex` is its `fr`; `cap` the limit of `fit-content()`. */
type Track = { min: Size; max: Size; flex: number; cap?: number };
type Lines = Map<string, number[]>;

const MAX_TRACKS = 1000;
const MAX_CELLS = 500_000;
const TOKEN = /\[[^\]]*\]|[a-z-]+\((?:[^()]|\([^()]*\))*\)|[^\s[]+/gi;

const auto = (): Track => ({ min: "auto", max: "auto", flex: 0 });

function sizeOf(value: string, em: number, room: number | null): Size {
  if (value === "min-content") return "min";
  if (value === "max-content") return "max";
  return toPx(value, em, room) ?? "auto";
}

function trackOf(token: string, em: number, room: number | null): Track {
  const fr = /^([\d.]+)fr$/.exec(token);
  if (fr) return { min: "auto", max: "auto", flex: num(fr[1]) };
  const fn = /^(minmax|fit-content)\((.*)\)$/.exec(token);
  if (fn?.[1] === "minmax") {
    const [a = "auto", b = "auto"] = splitOutside(fn[2]!, ",").map((v) => v.trim());
    const flex = /^([\d.]+)fr$/.exec(b);
    return { min: sizeOf(a, em, room), max: flex ? "auto" : sizeOf(b, em, room), flex: flex ? num(flex[1]) : 0 };
  }
  if (fn) {
    const cap = toPx(fn[2], em, room);
    return { min: "auto", max: "max", flex: 0, ...(cap !== null ? { cap } : {}) };
  }
  const size = sizeOf(token, em, room);
  return { min: size, max: size, flex: 0 };
}

/** A track list; `room` is what `%` and `repeat(auto-fill)` are of, or null when unknown. */
function tracksOf(value: string | undefined, em: number, room: number | null, gap: number): { tracks: Track[]; lines: Lines; fit: boolean } {
  const tracks: Track[] = [];
  const lines: Lines = new Map();
  let fit = false;
  const read = (text: string) => {
    for (const [token] of text.matchAll(TOKEN)) {
      if (tracks.length >= MAX_TRACKS) return;
      if (token[0] === "[") {
        for (const name of token.slice(1, -1).trim().split(/\s+/)) lines.set(name, [...(lines.get(name) ?? []), tracks.length + 1]);
        continue;
      }
      const repeat = /^repeat\(\s*([\w-]+)\s*,(.*)\)$/i.exec(token);
      if (!repeat) {
        tracks.push(trackOf(token.toLowerCase(), em, room));
        continue;
      }
      let count = num(repeat[1], 1);
      if (/^auto-/.test(repeat[1]!)) {
        const inner = tracksOf(repeat[2], em, room, gap).tracks;
        const each = inner.reduce((a, t) => a + (typeof t.max === "number" ? t.max : typeof t.min === "number" ? t.min : 0) + gap, 0);
        count = room !== null && each > 0 ? Math.max(1, Math.floor((room + gap + 0.01) / each)) : 1;
        fit ||= repeat[1] === "auto-fit";
      }
      for (let i = 0; i < count && tracks.length < MAX_TRACKS; i++) read(repeat[2]!);
    }
  };
  if (value && value !== "none") read(value);
  return { tracks, lines, fit };
}

type Placed = Child & { row: number; col: number; rows: number; cols: number };
type Grid = { items: Placed[]; columns: Track[]; rows: Track[]; colGap: number; rowGap: number };

/** Where an item starts (from 0) and how many tracks it covers; `at` null is up to the grid. */
function range(from: string | undefined, to: string | undefined, count: number, lines: Lines, limit: number): { at: number | null; span: number } {
  const read = (v: string | undefined, end: boolean): { line?: number; span?: number } => {
    const value = (v ?? "auto").trim();
    const span = /^span\s+(\d+)$/.exec(value) ?? /^(\d+)\s+span$/.exec(value);
    if (span) return { span: num(span[1], 1) };
    if (/^[-+]?\d+$/.test(value)) {
      const n = Number(value);
      return n > 0 ? { line: n } : n < 0 ? { line: Math.max(1, count + 2 + n) } : {};
    }
    if (value === "auto" || value.startsWith("span")) return {};
    const named = lines.get(`${value}-${end ? "end" : "start"}`) ?? lines.get(value);
    return named ? { line: named[0]! } : {};
  };
  const a = read(from, false);
  const b = read(to, true);
  let start: number | null = null;
  let span = 1;
  if (a.line !== undefined && b.line !== undefined) {
    start = Math.min(a.line, b.line);
    span = Math.abs(a.line - b.line) || 1;
  } else if (a.line !== undefined) [start, span] = [a.line, b.span ?? 1];
  else if (b.line !== undefined) {
    span = a.span ?? 1;
    start = Math.max(1, b.line - span);
  } else span = a.span ?? b.span ?? 1;
  return { at: start === null ? null : Math.min(start, limit) - 1, span: Math.min(MAX_TRACKS, Math.max(1, span)) };
}

function gridOf(ctx: Ctx, el: LiteElement, s: Computed, width: number | null, height: number | null): Grid {
  const em = num(s["font-size"], 16);
  const colGap = lengthOf(s, "column-gap", width) ?? 0;
  const rowGap = lengthOf(s, "row-gap", height) ?? 0;
  const children = itemsOf(ctx, el);
  const cols = tracksOf(s["grid-template-columns"], em, width, colGap);
  const rows = tracksOf(s["grid-template-rows"], em, height, rowGap);

  // Named areas are names for the lines around them.
  const areas = [...(s["grid-template-areas"] ?? "").matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => (m[1] ?? m[2])!.trim().split(/\s+/));
  areas.slice(0, MAX_TRACKS).forEach((names, r) => {
    names.slice(0, MAX_TRACKS).forEach((name, c) => {
      if (/^\.+$/.test(name)) return;
      const edge = (lines: Lines, key: string, at: number, pick: (a: number, b: number) => number) => lines.set(key, [pick(lines.get(key)?.[0] ?? at, at)]);
      edge(rows.lines, `${name}-start`, r + 1, Math.min);
      edge(rows.lines, `${name}-end`, r + 2, Math.max);
      edge(cols.lines, `${name}-start`, c + 1, Math.min);
      edge(cols.lines, `${name}-end`, c + 2, Math.max);
    });
  });
  while (rows.tracks.length < Math.min(MAX_TRACKS, areas.length)) rows.tracks.push(auto());
  while (cols.tracks.length < Math.min(MAX_TRACKS, areas[0]?.length ?? 0)) cols.tracks.push(auto());

  // Placement, in the direction items flow: `major` is the row they fill, or the column.
  const byColumn = /column/.test(s["grid-auto-flow"] ?? "");
  const dense = /dense/.test(s["grid-auto-flow"] ?? "");
  const wants = children.map((child) => {
    const r = range(child.s["grid-row-start"], child.s["grid-row-end"], rows.tracks.length, rows.lines, 10 * MAX_TRACKS);
    const c = range(child.s["grid-column-start"], child.s["grid-column-end"], cols.tracks.length, cols.lines, MAX_TRACKS);
    return { child, major: byColumn ? c : r, minor: byColumn ? r : c, done: null as null | { major: number; minor: number } };
  });
  // Spans no document needs would take all memory.
  if (wants.reduce((a, w) => a + w.major.span * w.minor.span, 0) > MAX_CELLS) {
    const most = Math.max(1, Math.floor(Math.sqrt(MAX_CELLS / wants.length)));
    for (const w of wants) for (const r of [w.major, w.minor]) r.span = Math.min(r.span, most);
  }
  let across = Math.max(1, (byColumn ? rows : cols).tracks.length);
  for (const w of wants) across = Math.max(across, (w.minor.at ?? 0) + w.minor.span);
  const taken = new Set<number>();
  const key = (a: number, b: number) => a * 2 ** 20 + b;
  const free = (a: number, b: number, w: (typeof wants)[number]) => {
    for (let i = 0; i < w.major.span; i++) for (let j = 0; j < w.minor.span; j++) if (taken.has(key(a + i, b + j))) return false;
    return true;
  };
  const put = (w: (typeof wants)[number], major: number, minor: number) => {
    w.done = { major, minor };
    for (let i = 0; i < w.major.span; i++) for (let j = 0; j < w.minor.span; j++) taken.add(key(major + i, minor + j));
  };
  /** Where the last item of the same shape went: there is no room for this one before it. */
  const searched = new Map<string, [number, number]>();
  for (const w of wants) if (w.major.at !== null && w.minor.at !== null) put(w, w.major.at, w.minor.at);
  for (const w of wants) {
    if (w.done || w.major.at === null) continue;
    const like = `${w.major.at} ${w.major.span} ${w.minor.span}`;
    let b = searched.get(like)?.[1] ?? 0;
    while (!free(w.major.at, b, w)) b++;
    searched.set(like, [w.major.at, b]);
    put(w, w.major.at, b);
    across = Math.max(across, b + w.minor.span);
  }
  let a = 0;
  let b = 0;
  for (const w of wants) {
    if (w.done) continue;
    const like = `auto ${w.minor.at} ${w.major.span} ${w.minor.span}`;
    if (dense) [a, b] = searched.get(like) ?? [0, 0];
    if (w.minor.at !== null) {
      if (w.minor.at < b) a++;
      b = w.minor.at;
      while (!free(a, b, w)) a++;
    } else {
      while (b + w.minor.span > across || !free(a, b, w)) {
        if (++b + w.minor.span > across) {
          a++;
          b = 0;
        }
      }
    }
    searched.set(like, [a, b]);
    put(w, a, b);
  }

  const items = wants.map(({ child, major, minor, done }): Placed => ({
    ...child,
    ...(byColumn ? { col: done!.major, row: done!.minor, cols: major.span, rows: minor.span } : { row: done!.major, col: done!.minor, rows: major.span, cols: minor.span }),
  }));
  // `auto-fit` drops the columns nothing is in; tracks beyond the template take the automatic size.
  if (cols.fit) cols.tracks.length = Math.max(1, Math.min(cols.tracks.length, items.reduce((a, i) => Math.max(a, i.col + i.cols), 1)));
  const extend = (tracks: Track[], count: number, value: string | undefined, room: number | null) => {
    const more = tracksOf(value ?? "auto", em, room, 0).tracks;
    for (let i = 0; tracks.length < count; i++) tracks.push({ ...(more[i % more.length] ?? auto()) });
  };
  let [lastCol, lastRow] = [0, 0];
  for (const i of items) {
    lastCol = Math.max(lastCol, i.col + i.cols);
    lastRow = Math.max(lastRow, i.row + i.rows);
  }
  extend(cols.tracks, Math.max(lastCol, 1), s["grid-auto-columns"], width);
  extend(rows.tracks, lastRow, s["grid-auto-rows"], height);
  return { items, columns: cols.tracks, rows: rows.tracks, colGap, rowGap };
}

type Part = { at: number; span: number; min: number; max: number };

/** Track sizes for `room` px (gaps left out of it), or as narrow or as wide as the content when it is a name. */
function sizeTracks(tracks: Track[], parts: Part[], gap: number, room: number | "min" | "max", stretch: boolean): number[] {
  const base = tracks.map((t) => (typeof t.min === "number" ? t.min : 0));
  const limit = tracks.map((t) => (typeof t.max === "number" ? t.max : t.flex ? Infinity : 0));
  const spanning: Part[] = [];
  for (const p of parts) {
    if (p.span > 1) {
      spanning.push(p);
      continue;
    }
    const t = tracks[p.at]!;
    if (typeof t.min !== "number") base[p.at] = Math.max(base[p.at]!, t.min === "max" ? p.max : typeof t.max === "number" ? Math.min(p.min, Math.max(t.max, 0)) : p.min);
    if (typeof t.max !== "number" && !t.flex) limit[p.at] = Math.max(limit[p.at]!, t.max === "min" ? p.min : p.max);
  }
  tracks.forEach((t, i) => {
    if (t.cap !== undefined) limit[i] = Math.min(limit[i]!, t.cap);
    limit[i] = Math.max(limit[i]!, base[i]!);
  });
  // What spans several tracks widens the ones sized by their content when they are too small together.
  for (const p of spanning.sort((a, b) => a.span - b.span)) {
    const inside = Array.from({ length: p.span }, (_, i) => p.at + i);
    const grow = (sizes: number[], want: number, which: number[]) => {
      const missing = want - gap * (p.span - 1) - inside.reduce((a, i) => a + sizes[i]!, 0);
      if (missing > 0 && which.length) for (const i of which) sizes[i]! += missing / which.length;
    };
    const flexible = inside.filter((i) => tracks[i]!.flex);
    grow(base, p.min, (flexible.length ? flexible : inside).filter((i) => typeof tracks[i]!.min !== "number"));
    if (!flexible.length) grow(limit, p.max, inside.filter((i) => typeof tracks[i]!.max !== "number"));
    for (const i of inside) limit[i] = Math.max(limit[i]!, base[i]!);
  }

  if (room === "min") return base;
  const flexing = tracks.map((_, i) => i).filter((i) => tracks[i]!.flex > 0);
  if (room === "max") {
    // One `fr` is what the neediest flexible track needs.
    const fr = Math.max(0, ...parts.filter((p) => p.span === 1 && tracks[p.at]!.flex).map((p) => p.max / Math.max(1, tracks[p.at]!.flex)));
    return tracks.map((t, i) => (t.flex ? Math.max(base[i]!, fr * t.flex) : limit[i]!));
  }

  const spare = () => room - base.reduce((a, v) => a + v, 0);
  // Up to what their content wants, evenly;
  let open = tracks.map((_, i) => i).filter((i) => !tracks[i]!.flex && limit[i]! > base[i]! + 0.001);
  while (open.length && spare() > 0.01) {
    const share = spare() / open.length;
    for (const i of open) base[i] = Math.min(limit[i]!, base[i]! + share);
    open = open.filter((i) => limit[i]! > base[i]! + 0.001);
  }
  if (flexing.length) {
    // then `fr` tracks share the rest, none below its content;
    let active = flexing;
    let rest = room - base.reduce((a, v, i) => a + (tracks[i]!.flex ? 0 : v), 0);
    for (;;) {
      const fr = Math.max(0, rest) / Math.max(1, active.reduce((a, i) => a + tracks[i]!.flex, 0));
      const stuck = active.filter((i) => base[i]! > fr * tracks[i]!.flex + 0.001);
      if (!stuck.length) {
        for (const i of active) base[i] = fr * tracks[i]!.flex;
        break;
      }
      for (const i of stuck) rest -= base[i]!;
      active = active.filter((i) => !stuck.includes(i));
    }
  } else if (stretch) {
    // or, with none, `auto` tracks do.
    const loose = tracks.map((_, i) => i).filter((i) => tracks[i]!.max === "auto");
    const extra = spare() / (loose.length || 1);
    if (extra > 0) for (const i of loose) base[i]! += extra;
  }
  return base;
}

const partsOf = (ctx: Ctx, items: Placed[]): Part[] =>
  items.map((i) => ({ at: i.col, span: i.cols, ...outerWidths(ctx, i.el, i.s, null) }));

export function gridWidths(ctx: Ctx, el: LiteElement, s: Computed): Widths {
  const g = gridOf(ctx, el, s, null, null);
  const parts = partsOf(ctx, g.items);
  const gaps = g.colGap * (g.columns.length - 1);
  const total = (room: "min" | "max") => sizeTracks(g.columns, parts, g.colGap, room, false).reduce((a, v) => a + v, 0) + gaps;
  return { min: total("min"), max: total("max") };
}

/** Where tracks start, with the room left over shared out as `justify-content` or `align-content` says. */
function starts(sizes: number[], gap: number, room: number | null, how: string): number[] {
  const total = sizes.reduce((a, v) => a + v, 0) + gap * Math.max(0, sizes.length - 1);
  const free = room === null ? 0 : Math.max(0, room - total);
  let at = 0;
  let between = 0;
  if (/end$|^right$/.test(how)) at = free;
  else if (how === "center") at = free / 2;
  else if (how === "space-between") between = sizes.length > 1 ? free / (sizes.length - 1) : 0;
  else if (how === "space-around") at = (between = free / sizes.length) / 2;
  else if (how === "space-evenly") at = between = free / (sizes.length + 1);
  return sizes.map((size) => {
    const start = at;
    at += size + gap + between;
    return start;
  });
}

export function layoutGrid(ctx: Ctx, el: LiteElement, s: Computed, x: number, y: number, width: number, inh: Inherited, height: number | null): { height: number; baseline: number | null } {
  const g = gridOf(ctx, el, s, width, height);
  if (!g.items.length && !g.rows.length) return { height: 0, baseline: null };
  const justify = s["justify-content"] ?? "normal";
  const cols = sizeTracks(g.columns, partsOf(ctx, g.items), g.colGap, width - g.colGap * (g.columns.length - 1), /^(normal|stretch)$/.test(justify));
  const colAt = starts(cols, g.colGap, width, justify);
  const extent = (at: number[], sizes: number[], from: number, span: number) => at[from + span - 1]! + sizes[from + span - 1]! - at[from]!;

  const keepFrom = ctx.keepFrom;
  const start = mark(ctx);
  const lay = (stretchTo: (number | null)[]) =>
    g.items.map((it, i): Laid & { it: Placed; top: number; bottom: number } => {
      const area = extent(colAt, cols, it.col, it.cols);
      const e = edgesOf(it.s, area);
      const how = (it.s["justify-self"] && it.s["justify-self"] !== "auto" ? it.s["justify-self"] : (s["justify-items"] ?? "stretch")).replace("flex-", "");
      const [autoL, autoR] = [it.s["margin-left"] === "auto", it.s["margin-right"] === "auto"];
      const sized = lengthOf(it.s, "width", area) !== null;
      const fill = !sized && !autoL && !autoR && /^(normal|stretch|legacy)$/.test(how);
      const wants = outerWidths(ctx, it.el, it.s, area);
      let w = fill ? Math.max(area, 0) : sized ? wants.max : Math.min(wants.max, Math.max(wants.min, area));
      if (fill) for (const [k, pick] of [["max-width", Math.min], ["min-width", Math.max]] as const) {
        const v = lengthOf(it.s, k, area);
        if (v !== null) w = pick(w, v + e.ml + e.mr + (it.s["box-sizing"] === "border-box" ? 0 : e.h));
      }
      const free = area - w;
      const dx = autoL ? (autoR ? free / 2 : free) : autoR ? 0 : how === "center" ? free / 2 : how === "end" || how === "right" ? free : 0;
      ctx.keepFrom = null;
      const laid = placeItem(ctx, it, x + colAt[it.col]! + dx, y + e.mt, area, inh, Math.max(0, w - e.ml - e.mr), stretchTo[i]!);
      return { ...laid, it, top: e.mt, bottom: e.mb };
    });

  const rowsFor = (laid: ReturnType<typeof lay>) => {
    const parts = laid.map((d) => ({ at: d.it.row, span: d.it.rows, min: d.h + d.top + d.bottom, max: d.h + d.top + d.bottom }));
    const align = s["align-content"] ?? "normal";
    const sizes = sizeTracks(g.rows, parts, g.rowGap, height === null ? "max" : Math.max(height - g.rowGap * (g.rows.length - 1), 0), /^(normal|stretch)$/.test(align));
    return { sizes, at: starts(sizes, g.rowGap, height, align) };
  };
  let laid = lay(g.items.map(() => null));
  let rows = rowsFor(laid);
  const roomOf = (d: (typeof laid)[number]) => extent(rows.at, rows.sizes, d.it.row, d.it.rows) - d.top - d.bottom;
  const stretches = (d: (typeof laid)[number]) => alignOf(d.it.s, s) === "stretch" && lengthOf(d.it.s, "height", null) === null && d.it.s["margin-top"] !== "auto" && d.it.s["margin-bottom"] !== "auto";
  if (ctx.relayouts < 4 && laid.some((d) => d.nested && stretches(d) && roomOf(d) > d.h + 0.5)) {
    // Flex and grid items use the height they are stretched to: laid out again, now that it is known.
    const to = laid.map((d) => (d.nested && stretches(d) ? roomOf(d) : null));
    rollback(ctx, start);
    ctx.relayouts++;
    laid = lay(to);
    ctx.relayouts--;
    rows = rowsFor(laid);
  }

  let baseline: number | null = null;
  let shift = 0;
  for (const d of laid) {
    const free = roomOf(d) - d.h;
    const align = alignOf(d.it.s, s);
    const [autoT, autoB] = [d.it.s["margin-top"] === "auto", d.it.s["margin-bottom"] === "auto"];
    const drop = autoT ? (autoB ? free / 2 : free) : autoB ? 0 : align === "center" ? free / 2 : align === "end" ? free : 0;
    shift = d.finish(stretches(d) ? Math.max(d.h, roomOf(d)) : d.h, shift);
    move(ctx, d.from, d.to, 0, rows.at[d.it.row]! + drop);
    if (d.it.row === 0 && d.baseline !== null) baseline ??= d.baseline + drop;
  }
  ctx.keepFrom = null;
  const last = g.rows.length - 1;
  const total = last < 0 ? 0 : rows.at[last]! + rows.sizes[last]!;
  // Short rows go to the next page whole, and a heading above stays with the first.
  rows.sizes.forEach((size, r) => {
    if (size > 0 && size <= 400) ctx.avoid.push({ top: y + rows.at[r]!, bottom: y + rows.at[r]! + size });
  });
  if (keepFrom !== null && last >= 0) ctx.avoid.push({ top: keepFrom, bottom: y + rows.at[0]! + Math.min(rows.sizes[0]!, 200), keep: true });
  return { height: total, baseline };
}
