/**
 * Inline content for the lite engine: text, links, badges and images turned into words, broken into
 * lines, aligned and placed on a shared baseline.
 */

import type { Prim } from "../core/layout-types.js";
import {
  PLAIN,
  decorationOf,
  edgesOf,
  fontSizeOf,
  imageTag,
  inheritedBy,
  insertAll,
  isBlock,
  isReplaced,
  lengthOf,
  num,
  placed,
  radiiOf,
  shiftPrim,
  textStyleOf,
  textTag,
  textWidth,
  type Ctx,
  type Inherited,
  type TextStyle,
  type Widths,
} from "./context.js";
import { toPx, type Computed } from "./css.js";
import type { LiteElement, LiteNode } from "./html.js";
import { layoutBox, outerWidths } from "./layout.js";
import { svgPrims, viewBoxOf } from "./svg.js";

/** An inline element with a background, border or padding: painted behind its words, line by line. */
type InlineBox = { s: Computed; alpha: number; depth: number; first?: Piece; last?: Piece; fromFirst: number; pastLast: number };

type Atom = { height: number; ascent: number; /** aligned to the line's edge, not to its text */ edge?: "top" | "bottom"; min: number; draw(x: number, y: number): void };
type Piece = {
  text: string;
  t: TextStyle;
  inh: Inherited;
  atom?: Atom;
  /** the text's or atom's own width */
  w: number;
  /** room before and after for the margins, borders and padding of the inline boxes it starts or ends */
  lead: number;
  trail: number;
  rise: number;
  boxes: InlineBox[];
  ids?: string[];
};
type Word = { pieces: Piece[]; spaceBefore: boolean; space: number; noBreakBefore: boolean };
export type Token = Word | "break";

type State = {
  tokens: Token[];
  /** a space was seen since the last word; and whether it may not end a line */
  space: number | null;
  spaceNoBreak: boolean;
  /** the next text continues the last word */
  joined: boolean;
  lead: number;
  ids: string[];
  boxes: InlineBox[];
  rise: number;
  pieces: number;
};

const wordWidth = (w: Word) => w.pieces.reduce((a, p) => a + p.lead + p.w + p.trail, 0);

const CJK = "\\u1100-\\u11FF\\u2E80-\\u303F\\u3040-\\u31FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7FF\\uF900-\\uFAFF\\uFF00-\\uFFEF";
/** Where a line may end inside a word: after a hyphen before a letter, a zero-width space, around CJK. */
const BREAKS = new RegExp(`(?<=[\\p{L}\\p{N}][-\\u2010\\u2013\\u2014])(?=\\p{L})|(?<=\\u200B)|(?<=[${CJK}])(?=[^\\s，。、！？：；）」』】])|(?<=[^\\s（「『【])(?=[${CJK}])(?![，。、！？：；）」』】])`, "u");

function transformed(text: string, how: string | undefined): string {
  if (how === "uppercase") return text.toUpperCase();
  if (how === "lowercase") return text.toLowerCase();
  if (how === "capitalize") return text.replace(/(^|[\s(\-"'“‘])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
  return text;
}

/** Turns inline nodes into words. `measuring` sizes atoms without laying them out. */
export function collect(ctx: Ctx, nodes: LiteNode[], s: Computed, inh: Inherited, containing: number, measuring = false): Token[] {
  const state: State = { tokens: [], space: null, spaceNoBreak: false, joined: false, lead: 0, ids: [], boxes: [], rise: 0, pieces: 0 };
  walk(ctx, nodes, s, inh, containing, measuring, state);
  return state.tokens;
}

function add(state: State, piece: Omit<Piece, "lead" | "trail" | "boxes" | "rise" | "ids">, space: number, breakBefore: boolean): Piece {
  const full: Piece = { ...piece, lead: state.lead, trail: 0, rise: state.rise, boxes: [...state.boxes], ...(state.ids.length ? { ids: state.ids } : {}) };
  state.lead = 0;
  state.ids = [];
  state.pieces++;
  for (const b of state.boxes) {
    b.first ??= full;
    b.last = full;
  }
  const last = state.tokens[state.tokens.length - 1];
  if (state.joined && state.space === null && !breakBefore && last && last !== "break") last.pieces.push(full);
  else state.tokens.push({ pieces: [full], spaceBefore: state.space !== null, space: state.space ?? space, noBreakBefore: state.space !== null && state.spaceNoBreak });
  state.space = null;
  return full;
}

function walk(ctx: Ctx, nodes: LiteNode[], s: Computed, inh: Inherited, containing: number, measuring: boolean, state: State): void {
  const ws = s["white-space"] ?? "normal";
  const noWrap = ws === "nowrap" || ws === "pre";
  const t = textStyleOf(ctx, s, inh);
  const newLine = () => {
    state.tokens.push("break");
    state.space = null;
    state.joined = false;
  };

  for (const node of nodes) {
    if (node.kind === "text") {
      const keepLines = /^(pre|pre-wrap|pre-line|break-spaces)$/.test(ws);
      const keepSpaces = keepLines && ws !== "pre-line";
      let text = transformed(node.text.replace(/\u00ad/g, ""), s["text-transform"]);
      if (keepSpaces) text = text.replace(/\t/g, "    ").replace(/\r/g, "");
      const lines = keepLines ? text.split("\n") : [text];
      lines.forEach((line, i) => {
        if (i > 0) newLine();
        if (keepSpaces) {
          // Kept spaces are drawn as they are: with the word before them, so the next may wrap.
          for (const part of line.match(/ +|[^ ]+ */g) ?? []) {
            add(state, { text: part.replace(/ /g, "\u00a0"), t, inh, w: textWidth(ctx, part, t) }, 0, true);
          }
          state.joined = false;
          return;
        }
        for (const part of line.split(/([ \t\n\r\f]+)/)) {
          if (!part) continue;
          if (/^[ \t\n\r\f]/.test(part)) {
            if (state.space === null) {
              state.space = t.space;
              state.spaceNoBreak = noWrap;
            }
            state.joined = false;
            continue;
          }
          const bits = noWrap ? [part] : part.split(BREAKS);
          bits.forEach((bit, k) => {
            const clean = bit.replace(/\u200B/g, "");
            if (clean) add(state, { text: clean, t, inh, w: textWidth(ctx, clean, t) }, t.space, k > 0);
            state.joined = true;
          });
        }
      });
      continue;
    }

    const cs = ctx.styles.get(node)!;
    if (cs.display === "none") continue;
    if (node.tag === "br") {
      newLine();
      continue;
    }
    if (isReplaced(node)) {
      const atom = imageAtom(ctx, node, cs, containing, inh.alpha, measuring);
      if (atom) {
        add(state, { text: "", t, inh, atom, w: atom.width }, t.space, true);
        state.joined = false;
      }
      continue;
    }
    if (node.attrs.id) state.ids.push(node.attrs.id);
    if (cs.display && cs.display !== "inline" && cs.display !== "contents") {
      const atom = boxAtom(ctx, node, cs, containing, inh, measuring);
      add(state, { text: "", t, inh, atom, w: atom.width }, t.space, true);
      state.joined = false;
      continue;
    }

    const e = edgesOf(cs, containing);
    const painted = e.h > 0 || e.v > 0 || !!cs["background-color"] || !!cs["background-image"];
    const childInh = inheritedBy(node, cs, inh);
    const size = fontSizeOf(s);
    const va = cs["vertical-align"];
    const rise = va === "super" ? size * 0.34 : va === "sub" ? -size * 0.2 : (toPx(va, size, size) ?? 0);
    const savedRise = state.rise;
    state.rise += rise;
    const box: InlineBox = { s: cs, alpha: childInh.alpha, depth: state.boxes.length, fromFirst: state.lead + e.ml, pastLast: 0 };
    state.lead += e.ml + e.bl + e.pl;
    if (painted) state.boxes.push(box);
    const before = state.pieces;
    walk(ctx, node.children, cs, childInh, containing, measuring, state);
    if (painted) state.boxes.pop();
    const last = lastPiece(state.tokens);
    if (last && state.pieces > before) {
      last.trail += e.pr + e.br;
      box.pastLast = last.trail;
      last.trail += e.mr;
    }
    state.rise = savedRise;
  }
}

function lastPiece(tokens: Token[]): Piece | undefined {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i]!;
    if (t !== "break") return t.pieces[t.pieces.length - 1];
  }
  return undefined;
}

/** The narrowest these words can be set, and their width on one line. */
export function tokenWidths(tokens: Token[]): Widths {
  let min = 0;
  let max = 0;
  let line = 0;
  let run = 0;
  let start = true;
  for (const t of tokens) {
    if (t === "break") {
      max = Math.max(max, line);
      line = run = 0;
      start = true;
      continue;
    }
    const w = wordWidth(t);
    const gap = !start && t.spaceBefore ? t.space : 0;
    line += gap + w;
    const narrow = t.pieces.length === 1 && t.pieces[0]!.atom ? w - t.pieces[0]!.w + t.pieces[0]!.atom.min : w;
    run = t.noBreakBefore && !start ? run + gap + narrow : narrow;
    min = Math.max(min, run);
    start = false;
  }
  return { min, max: Math.max(max, line) };
}

/** Cuts a word too wide for any line into pieces that fit. */
function fit(ctx: Ctx, tokens: Token[], width: number): Token[] {
  const out: Token[] = [];
  for (const tok of tokens) {
    if (tok === "break" || tok.pieces.length !== 1 || tok.pieces[0]!.atom || wordWidth(tok) <= width + 0.01) {
      out.push(tok);
      continue;
    }
    const p = tok.pieces[0]!;
    const room = Math.max(1, width - p.lead - p.trail);
    const parts: string[] = [];
    let cur = "";
    let w = 0;
    // (a letter with its marks)
    for (const ch of p.text.match(/\P{M}?\p{M}*/gu) ?? []) {
      if (!ch) continue;
      const cw = textWidth(ctx, ch, p.t);
      if (cur && w + cw > room) {
        parts.push(cur);
        cur = "";
        w = 0;
      }
      cur += ch;
      w += cw;
    }
    parts.push(cur);
    parts.forEach((text, i) => {
      const piece: Piece = { ...p, text, w: textWidth(ctx, text, p.t), lead: i ? 0 : p.lead, trail: i === parts.length - 1 ? p.trail : 0 };
      if (i) delete piece.ids;
      for (const b of p.boxes) {
        if (b.first === p && i === 0) b.first = piece;
        if (b.last === p && i === parts.length - 1) b.last = piece;
      }
      out.push({ pieces: [piece], spaceBefore: i === 0 && tok.spaceBefore, space: tok.space, noBreakBefore: false });
    });
  }
  return out;
}

export type Lines = { height: number; baseline: number | null };

/** Sets words as lines in [x, x + width] from y down. `el` is the block they are in. */
export function layoutLines(ctx: Ctx, words: Token[], el: LiteElement, s: Computed, x: number, y: number, width: number): Lines {
  const rtl = s.direction === "rtl";
  const a = s["text-align"] ?? "start";
  const align = a === "center" || a === "-webkit-center" ? "center" : a === "right" || a === "-webkit-right" || a === (rtl ? "start" : "end") ? "right" : a === "justify" ? "justify" : "left";
  const wrap = !/^(nowrap|pre)$/.test(s["white-space"] ?? "");
  const tokens = wrap ? fit(ctx, words, width) : words;
  const strut = textStyleOf(ctx, s, PLAIN);
  const strutHalf = (strut.lineHeight - strut.ascent - strut.descent) / 2;
  const tag = textTag(ctx, el);
  const lines: [number, number][] = [];
  let indent = lengthOf(s, "text-indent", width) ?? 0;
  let firstBaseline: number | null = null;
  let top = y;
  let i = 0;

  while (i < tokens.length) {
    // The words that fit.
    const line: Word[] = [];
    let used = 0;
    let ended = false;
    while (i < tokens.length) {
      const tok = tokens[i]!;
      if (tok === "break") {
        i++;
        ended = true;
        break;
      }
      const w = wordWidth(tok);
      const gap = line.length && tok.spaceBefore ? tok.space : 0;
      if (wrap && line.length && !tok.noBreakBefore) {
        // With whatever may not be separated from it.
        let run = w;
        for (let k = i + 1; k < tokens.length; k++) {
          const next = tokens[k]!;
          if (next === "break" || !next.noBreakBefore) break;
          run += next.space + wordWidth(next);
        }
        if (used + gap + run > width - indent + 0.01) break;
      }
      used += gap + w;
      line.push(tok);
      i++;
    }

    let above = strut.ascent + strutHalf;
    let below = strut.descent + strutHalf;
    for (const word of line) {
      for (const p of word.pieces) {
        if (p.atom?.edge) continue;
        if (p.atom) {
          above = Math.max(above, p.atom.ascent + p.rise);
          below = Math.max(below, p.atom.height - p.atom.ascent - p.rise);
        } else {
          const half = (p.t.lineHeight - p.t.ascent - p.t.descent) / 2;
          above = Math.max(above, p.t.ascent + half + p.rise);
          below = Math.max(below, p.t.descent + half - p.rise);
        }
      }
    }
    for (const { atom } of line.flatMap((w) => w.pieces)) {
      if (atom?.edge === "top") below = Math.max(below, atom.height - above);
      else if (atom?.edge === "bottom") above = Math.max(above, atom.height - below);
    }
    const bottom = top + above + below;
    if (line.length) {
      const baseline = top + above;
      firstBaseline ??= baseline;
      drawLine(ctx, line, {
        x: x + (align === "right" ? width - indent - used : align === "center" ? indent + (width - indent - used) / 2 : indent),
        baseline,
        top,
        bottom,
        extra: align === "justify" && !ended && i < tokens.length ? width - indent - used : 0,
        tag,
      });
      lines.push([top, bottom]);
      placed(ctx, top, bottom);
    }
    top = bottom;
    indent = 0;
  }
  if (lines.length > 1) ctx.paragraphs.push(lines.flat());
  return { height: top - y, baseline: firstBaseline };
}

const SAFE_HREF = /^(https?:|mailto:|tel:)/i;

function link(ctx: Ctx, href: string, x: number, y: number, w: number, h: number): void {
  if (href.startsWith("#")) {
    let dest = href.slice(1);
    try {
      dest = decodeURIComponent(dest);
    } catch {
      // as written
    }
    if (dest) ctx.prims.push({ type: "link", x, y, w, h, href, dest, alpha: 1 });
  } else if (SAFE_HREF.test(href)) ctx.prims.push({ type: "link", x, y, w, h, href, alpha: 1 });
}

function drawLine(ctx: Ctx, line: Word[], at: { x: number; baseline: number; top: number; bottom: number; extra: number; tag: { tag?: number } }): void {
  const { baseline } = at;
  const gaps = line.filter((w, k) => k > 0 && w.spaceBefore).length;
  const stretch = gaps && at.extra > 0 ? at.extra / gaps : 0;
  const start = ctx.prims.length;
  const boxes = new Map<InlineBox, { x0: number; x1: number }>();
  let x = at.x;
  // Words in one style become one piece of text: smaller files, unbroken underlines, better copying.
  let run: { text: string; x: number; w: number; p: Piece } | null = null;
  const flush = () => {
    if (!run) return;
    const { p } = run;
    const y = baseline - p.rise - p.t.ascent;
    const h = p.t.ascent + p.t.descent;
    if (p.t.info.visible) {
      ctx.prims.push({ type: "text", text: run.text, x: run.x, y, w: run.w, h, baseline: baseline - p.rise, style: p.t.info, alpha: p.inh.alpha, ...at.tag });
    }
    if (p.inh.href) link(ctx, p.inh.href, run.x, y, run.w, h);
    run = null;
  };

  line.forEach((word, k) => {
    const gap = k > 0 && word.spaceBefore ? word.space + stretch : 0;
    word.pieces.forEach((p, j) => {
      const space = j === 0 ? gap : 0;
      const left = x + space + p.lead;
      for (const id of p.ids ?? []) ctx.anchors.push({ id, y: baseline - p.t.ascent });
      if (p.atom) {
        flush();
        const y = p.atom.edge === "top" ? at.top : p.atom.edge === "bottom" ? at.bottom - p.atom.height : baseline - p.rise - p.atom.ascent;
        p.atom.draw(left, y);
        if (p.inh.href) link(ctx, p.inh.href, left, y, p.w, p.atom.height);
      } else {
        const joins = run && !stretch && !p.lead && !run.p.trail && run.p.t === p.t && run.p.rise === p.rise && run.p.inh === p.inh && (space === 0 || (!p.t.spaced && word.space === p.t.space));
        if (run && joins) {
          run.text += (space ? " " : "") + p.text;
          run.w = left + p.w - run.x;
          run.p = p;
        } else {
          flush();
          run = { text: p.text, x: left, w: p.w, p };
        }
      }
      for (const b of p.boxes) {
        const x0 = b.first === p ? x + space + b.fromFirst : left;
        const x1 = left + p.w + (b.last === p ? b.pastLast : 0);
        const had = boxes.get(b);
        if (had) had.x1 = Math.max(had.x1, x1);
        else boxes.set(b, { x0, x1 });
      }
      x = left + p.w + p.trail;
    });
  });
  flush();

  const behind: Prim[] = [];
  for (const [b, { x0, x1 }] of [...boxes].sort((m, n) => m[0].depth - n[0].depth)) {
    const e = edgesOf(b.s, 0);
    const t = textStyleOf(ctx, b.s, PLAIN);
    const rise = b.first?.rise ?? 0;
    behind.push(...decorationOf(ctx, b.s, x0, baseline - rise - t.ascent - e.pt - e.bt, x1 - x0, t.ascent + t.descent + e.v, b.alpha));
  }
  insertAll(ctx, [{ at: start, prims: behind }]);
}

// ---- images and inline blocks ----------------------------------------------------------------

/** Width and height in px of a PNG or JPEG, from its header. */
export function imageSize(b: Uint8Array): { w: number; h: number } | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return { w: view.getUint32(16), h: view.getUint32(20) };
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff || b[i + 1] === 0xff) {
      i++;
      continue;
    }
    const marker = b[i + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: view.getUint16(i + 5), w: view.getUint16(i + 7) };
    }
    i += 2 + view.getUint16(i + 2);
  }
  return null;
}

/** How an atom sits on its line, by its `vertical-align`: `baseline` is its own, from its top. */
function seat(s: Computed, height: number, baseline: number): Pick<Atom, "ascent" | "edge"> {
  const va = s["vertical-align"];
  if (va === "middle") return { ascent: height / 2 + fontSizeOf(s) * 0.25 };
  if (va === "top" || va === "text-top") return { ascent: baseline, edge: "top" };
  if (va === "bottom" || va === "text-bottom") return { ascent: baseline, edge: "bottom" };
  return { ascent: baseline + (toPx(va, fontSizeOf(s), fontSizeOf(s)) ?? 0) };
}

/** `ratio` null: none; `fills`: only the ratio is known, not a size. */
type Natural = { w: number; h: number; ratio?: number | null; fills?: boolean };

function svgSize(svg: LiteElement): Natural {
  const px = (v: string | undefined) => (v && !v.includes("%") ? toPx(v, 16) : null);
  const [w, h, box] = [px(svg.attrs.width), px(svg.attrs.height), viewBoxOf(svg)];
  const ratio = box ? box.w / box.h : w && h ? w / h : null;
  if (w === null && h === null && box) return { w: box.w, h: box.h, ratio, fills: true };
  return { w: w ?? (h !== null && ratio ? h * ratio : 300), h: h ?? (w !== null && ratio ? w / ratio : 150), ratio };
}

/** More pixels than this are not decoded: a small file can claim to be enormous. */
const MAX_PIXELS = 100_000_000;

export function imageAtom(ctx: Ctx, el: LiteElement, s: Computed, containing: number, alpha: number, measuring: boolean): (Atom & { width: number }) | null {
  const src = el.attrs.src ?? "";
  const svg = el.tag === "svg" ? el : ctx.svgs.get(src);
  const bytes = svg ? undefined : ctx.images.get(src);
  const natural: Natural | null = svg ? svgSize(svg) : bytes ? imageSize(bytes) : null;
  if (bytes && natural && natural.w * natural.h > MAX_PIXELS) {
    ctx.warnings.add(`an image of ${natural.w} x ${natural.h} pixels was left out: too large`);
    return null;
  }
  if (!natural || !natural.w || !natural.h) {
    if (svg) return null;
    const name = src.length > 80 ? `${src.slice(0, 60)}…` : src;
    ctx.warnings.add(
      bytes || /^data:|\.(webp|gif|avif)(\?|$)/i.test(src)
        ? `the image "${name}" was left out: lite mode draws PNG, JPEG and SVG`
        : `the image "${name}" was left out: pass its bytes in \`images\`, or use a data: URL`,
    );
    return null;
  }
  // Percentages say nothing about how wide a column must be.
  const percentOf = measuring ? null : containing;
  const e = edgesOf(s, percentOf);
  const inset = s["box-sizing"] === "border-box";
  const get = (k: string, pct: number | null, pad: number) => {
    const v = lengthOf(s, k, pct);
    return v === null ? null : Math.max(0, inset ? v - pad : v);
  };
  let w = get("width", percentOf, e.h);
  let h = get("height", null, e.v);
  const ratio = natural.ratio === undefined ? natural.w / natural.h : natural.ratio;
  const auto = { w: w === null, h: h === null };
  // An inline <svg> with only a viewBox is as wide as the line.
  const own = natural.fills && el.tag === "svg" && !measuring ? Math.max(0, containing - e.h - e.ml - e.mr) : natural.w;
  if (w === null) w = h === null || !ratio ? own : h * ratio;
  if (h === null) h = ratio ? w / ratio : natural.h;
  const maxW = get("max-width", percentOf, e.h);
  const maxH = get("max-height", null, e.v);
  if (maxW !== null && w > maxW) {
    w = maxW;
    if (auto.h && ratio) h = w / ratio;
  }
  if (maxH !== null && h > maxH) {
    h = maxH;
    if (auto.w && ratio) w = h * ratio;
  }
  const [iw, ih] = [w, h];
  const shrinks = (natural.fills && auto.w && auto.h) || /%/.test(`${s.width ?? ""}${s["max-width"] ?? ""}`);
  const width = iw + e.h + e.ml + e.mr;
  const height = ih + e.v + e.mt + e.mb;
  return {
    width,
    height,
    min: shrinks ? 0 : width,
    ...seat(s, height, height),
    draw(x, y) {
      const bx = x + e.ml, by = y + e.mt;
      ctx.prims.push(...decorationOf(ctx, s, bx, by, iw + e.h, ih + e.v, alpha));
      if (s.visibility === "hidden") return;
      if (svg) ctx.prims.push(...svgPrims(ctx, svg, bx + e.bl + e.pl, by + e.bt + e.pt, iw, ih, alpha * num(s.opacity, 1)));
      else ctx.prims.push({
        type: "image", x: bx + e.bl + e.pl, y: by + e.bt + e.pt, w: iw, h: ih, radii: radiiOf(s, iw, ih), alpha: alpha * num(s.opacity, 1),
        bytes: bytes!, naturalW: natural.w, naturalH: natural.h, fit: s["object-fit"] ?? "fill", ...imageTag(ctx, el),
      });
      if (el.attrs.id) ctx.anchors.push({ id: el.attrs.id, y: by });
    },
  };
}

/** The block that an inline-level box is inside: `inline-flex` is a flex container, and so on. */
export const blockified = (display: string | undefined): string => /^inline-(flex|grid|table)$/.exec(display ?? "")?.[1] ?? "block";

/** An inline-block: laid out on its own, as wide as its content up to the line, and placed like a word. */
function boxAtom(ctx: Ctx, el: LiteElement, s: Computed, containing: number, inh: Inherited, measuring: boolean): Atom & { width: number } {
  const want = outerWidths(ctx, el, s, measuring ? null : containing);
  if (measuring) return { width: want.max, min: want.min, height: 0, ascent: 0, draw: () => {} };
  const e = edgesOf(s, containing);
  const width = Math.min(want.max, Math.max(want.min, containing));
  // Drawn at the origin into lists of its own, then moved to its place on the line.
  const outer = { ...ctx };
  Object.assign(ctx, { prims: [], avoid: [], breaks: [], paragraphs: [], repeats: [], headings: [], anchors: [], keepFrom: null });
  const block: Computed = { ...s, display: blockified(s.display) };
  const r = layoutBox(ctx, el, block, 0, e.mt, width, inh, { width: width - e.ml - e.mr, root: true });
  const { prims, headings, anchors } = ctx;
  Object.assign(ctx, {
    prims: outer.prims, avoid: outer.avoid, breaks: outer.breaks, paragraphs: outer.paragraphs,
    repeats: outer.repeats, headings: outer.headings, anchors: outer.anchors, keepFrom: outer.keepFrom,
  });
  const height = r.height + e.mt + e.mb;
  return {
    width,
    height,
    min: want.min,
    ...seat(s, height, r.baseline ?? height),
    draw(x, y) {
      for (const p of prims) {
        shiftPrim(p, x, y);
        ctx.prims.push(p);
      }
      for (const h of headings) ctx.headings.push({ ...h, y: h.y + y });
      for (const a of anchors) ctx.anchors.push({ ...a, y: a.y + y });
    },
  };
}

export const isInline = (ctx: Ctx, n: LiteNode): boolean => n.kind === "text" || !isBlock(ctx.styles.get(n)!);
