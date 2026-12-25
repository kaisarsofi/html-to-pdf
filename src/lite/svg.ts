/**
 * SVG for the lite engine, as real vector paths and text: logos, icons, signatures, simple charts.
 * Shapes, groups, transforms, `use` and `symbol`, gradients, clip paths and text; not filters, masks,
 * patterns or pictures inside an SVG.
 */

import type { Rgba } from "../core/color.js";
import { invertMatrix, multiplyMatrix, type ResolvedStop } from "../core/layout-math.js";
import type { Matrix, Prim, Rect, VectorShape } from "../core/layout-types.js";
import { parseSvgPath, shapeToPath, type PathSegment } from "../core/svg-path.js";
import { colorOf, fontOf, num, type Ctx } from "./context.js";
import { toPx, type Computed } from "./css.js";
import type { LiteElement, LiteNode } from "./html.js";
import { averageColor, isTranslucent, rasterGradient } from "./paint.js";

/** Drawn elements per SVG, so that `use` of `use` of `use` cannot run away. */
const SHAPES = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);
const NOTHING = new Set(["defs", "title", "desc", "metadata", "style", "script", "symbol", "clippath", "lineargradient", "radialgradient", "marker"]);
const INHERITED = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "fill-rule", "fill-opacity", "stroke-opacity", "color", "font-family", "font-size", "font-weight", "font-style", "text-anchor"];

const numbers = (v: string | undefined) => (v ?? "").trim().split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n));

export function viewBoxOf(el: LiteElement): { x: number; y: number; w: number; h: number } | null {
  const v = numbers(el.attrs.viewbox);
  return v.length === 4 && v[2]! > 0 && v[3]! > 0 ? { x: v[0]!, y: v[1]!, w: v[2]!, h: v[3]! } : null;
}

function transformOf(value: string | undefined): Matrix {
  let out: Matrix = [1, 0, 0, 1, 0, 0];
  for (const [, name, args] of (value ?? "").matchAll(/([a-z]+)\s*\(([^)]*)\)/gi)) {
    const a = numbers(args);
    const rad = ((a[0] ?? 0) * Math.PI) / 180;
    let m: Matrix | null = null;
    switch (name!.toLowerCase()) {
      case "matrix": if (a.length === 6) m = a as Matrix; break;
      case "translate": m = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]; break;
      case "scale": m = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]; break;
      case "skewx": m = [1, 0, Math.tan(rad), 1, 0, 0]; break;
      case "skewy": m = [1, Math.tan(rad), 0, 1, 0, 0]; break;
      case "rotate": {
        const [c, s, x, y] = [Math.cos(rad), Math.sin(rad), a[1] ?? 0, a[2] ?? 0];
        m = [c, s, -s, c, x - c * x + s * y, y - s * x - c * y];
      }
    }
    if (m) out = multiplyMatrix(out, m);
  }
  return out;
}

const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const mapped = (segments: PathSegment[], m: Matrix): PathSegment[] =>
  segments.map((s) => {
    if (s.op === "M" || s.op === "L") {
      const [x, y] = apply(m, s.x, s.y);
      return { op: s.op, x, y };
    }
    if (s.op !== "C") return s;
    const [x1, y1] = apply(m, s.x1, s.y1), [x2, y2] = apply(m, s.x2, s.y2), [x, y] = apply(m, s.x, s.y);
    return { op: "C", x1, y1, x2, y2, x, y };
  });

/** The exact bounds of a path. */
function boundsOf(segments: PathSegment[]): Rect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number) => {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  };
  let cx = 0, cy = 0;
  for (const s of segments) {
    if (s.op !== "M" && s.op !== "L" && s.op !== "C") continue;
    if (s.op === "C") {
      const at = (a: number, b: number, c: number, d: number, t: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;
      for (const [p0, p1, p2, p3] of [[cx, s.x1, s.x2, s.x], [cy, s.y1, s.y2, s.y]] as const) {
        const a = -p0 + 3 * p1 - 3 * p2 + p3, b = 2 * (p0 - 2 * p1 + p2), c = p1 - p0;
        const root = Math.sqrt(b * b - 4 * a * c);
        for (const t of Math.abs(a) < 1e-9 ? [-c / b] : [(-b + root) / (2 * a), (-b - root) / (2 * a)]) {
          if (t > 0 && t < 1) add(at(cx, s.x1, s.x2, s.x, t), at(cy, s.y1, s.y2, s.y, t));
        }
      }
    }
    add(s.x, s.y);
    cx = s.x;
    cy = s.y;
  }
  return Number.isFinite(x0 + y0 + x1 + y1) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** Elements by id, for the whole document an SVG is in. */
const indexes = new WeakMap<LiteElement, Map<string, LiteElement>>();
function idsOf(el: LiteElement): Map<string, LiteElement> {
  let root = el;
  while (root.parent) root = root.parent;
  let ids = indexes.get(root);
  if (!ids) {
    indexes.set(root, (ids = new Map()));
    const visit = (e: LiteElement) => {
      if (e.attrs.id && !ids!.has(e.attrs.id)) ids!.set(e.attrs.id, e);
      for (const c of e.children) if (c.kind === "element") visit(c);
    };
    visit(root);
  }
  return ids;
}

type Gradient = { linear: boolean; stops: ResolvedStop[]; matrix: Matrix; own: boolean; at: (name: string, fallback: string) => number };
type Paint = { color: Rgba } | { gradient: Gradient; color: Rgba } | null;
/** Styles an element inherits from where it is used rather than from where it is written. */
type Swap = { from: Computed; to: Computed };

/** Draws `svg` into the box (x, y, w, h) in CSS px. */
export function svgPrims(ctx: Ctx, svg: LiteElement, x: number, y: number, w: number, h: number, alpha: number): Prim[] {
  if (w <= 0 || h <= 0) return [];
  const out: Prim[] = [];
  const ids = idsOf(svg);
  const using = new Set<LiteElement>();
  let left = ctx.limits.maxShapes;
  /** the size percentages are of */
  let view = { w, h };
  let ink: Rect | null = null;
  const inked = (r: Rect, grow = 0) => {
    const x0 = Math.min(ink?.x ?? Infinity, r.x - grow), y0 = Math.min(ink?.y ?? Infinity, r.y - grow);
    ink = { x: x0, y: y0, w: Math.max(ink ? ink.x + ink.w : -Infinity, r.x + r.w + grow) - x0, h: Math.max(ink ? ink.y + ink.h : -Infinity, r.y + r.h + grow) - y0 };
  };
  const unsupported = (what: string) => ctx.warnings.add(`${what} in an SVG is not drawn in lite mode`);

  const styleOf = (el: LiteElement, swaps: Swap[]): Computed => {
    let s = ctx.styles.get(el) ?? {};
    for (const { from, to } of swaps) {
      for (const k of INHERITED) if (s[k] === from[k] && to[k] !== from[k]) s = { ...s, [k]: to[k]! };
    }
    return s;
  };
  const lengthIn = (v: string | undefined, s: Computed, axis: "x" | "y" | "both"): number =>
    toPx(v, num(s["font-size"], 16), axis === "x" ? view.w : axis === "y" ? view.h : Math.hypot(view.w, view.h) / Math.SQRT2) ?? 0;
  const axisOf = (name: string) => (/^(x|cx|x1|x2|rx|width|dx|fx)$/.test(name) ? "x" : /^(y|cy|y1|y2|ry|height|dy|fy)$/.test(name) ? "y" : "both");
  const target = (el: LiteElement) => {
    const href = el.attrs.href ?? el.attrs["xlink:href"] ?? "";
    return href.startsWith("#") ? ids.get(href.slice(1)) : undefined;
  };

  /** User space to px, for a viewport of its own (`svg`, `symbol`). */
  const viewport = (el: LiteElement, at: Rect): Matrix => {
    const vb = viewBoxOf(el);
    if (!vb) return [1, 0, 0, 1, at.x, at.y];
    const fit = (el.attrs.preserveaspectratio ?? "xMidYMid meet").trim();
    let [sx, sy] = [at.w / vb.w, at.h / vb.h];
    if (fit.startsWith("none")) return [sx, 0, 0, sy, at.x - vb.x * sx, at.y - vb.y * sy];
    sx = sy = fit.endsWith("slice") ? Math.max(sx, sy) : Math.min(sx, sy);
    const place = (key: string, spare: number) => (new RegExp(`${key}Min`, "i").test(fit) ? 0 : new RegExp(`${key}Max`, "i").test(fit) ? spare : spare / 2);
    return [sx, 0, 0, sy, at.x + place("x", at.w - vb.w * sx) - vb.x * sx, at.y + place("y", at.h - vb.h * sy) - vb.y * sy];
  };

  const gradientOf = (el: LiteElement, depth = 0): Gradient | null => {
    const from = depth < 5 ? target(el) : undefined;
    const base = from && /gradient$/.test(from.tag) ? gradientOf(from, depth + 1) : null;
    const own: ResolvedStop[] = [];
    for (const c of el.children) {
      if (c.kind !== "element" || c.tag !== "stop") continue;
      const s = ctx.styles.get(c) ?? {};
      const color = colorOf(s["stop-color"] ?? "#000", colorOf(s.color ?? "#000"));
      const offset = num(c.attrs.offset) / (c.attrs.offset?.trim().endsWith("%") ? 100 : 1);
      own.push({ pos: Math.max(own[own.length - 1]?.pos ?? 0, Math.min(1, Math.max(0, offset))), color: { ...color, a: color.a * num(s["stop-opacity"], 1) } });
    }
    const stops = own.length ? own : (base?.stops ?? []);
    const userSpace = el.attrs.gradientunits ? el.attrs.gradientunits === "userSpaceOnUse" : base ? !base.own : false;
    return {
      linear: el.tag === "lineargradient",
      stops,
      matrix: el.attrs.gradienttransform ? transformOf(el.attrs.gradienttransform) : (base?.matrix ?? [1, 0, 0, 1, 0, 0]),
      own: !userSpace,
      at(name, fallback) {
        const v = el.attrs[name];
        if (v === undefined && base) return base.at(name, fallback);
        const value = v ?? fallback;
        return userSpace ? lengthIn(value, {}, axisOf(name)) : value.endsWith("%") ? parseFloat(value) / 100 : num(value);
      },
    };
  };

  const paintOf = (value: string | undefined, fallback: string, s: Computed): Paint => {
    const v = (value ?? fallback).trim();
    if (v === "none") return null;
    const ref = /^url\(\s*["']?#([^"')]+)["']?\s*\)\s*(.*)$/.exec(v);
    if (!ref) return { color: colorOf(v, colorOf(s.color ?? "#000")) };
    const el = ids.get(ref[1]!);
    if (el && /gradient$/.test(el.tag)) {
      const gradient = gradientOf(el)!;
      if (!gradient.stops.length) return null;
      if (gradient.stops.length === 1) return { color: gradient.stops[0]!.color };
      return { gradient, color: averageColor(gradient.stops) };
    }
    if (el) unsupported(`<${el.tag}>`);
    return ref[2] ? paintOf(ref[2], "none", s) : null;
  };

  /** Fills a path with a gradient: clipped to the path, the gradient is drawn over its bounds. */
  const fillGradient = (segments: PathSegment[], m: Matrix, g: Gradient, evenOdd: boolean, opacity: number) => {
    const path = mapped(segments, m);
    const box = boundsOf(path);
    const own = boundsOf(segments);
    if (!box || !own || !box.w || !box.h) return;
    const toPage = multiplyMatrix(g.own ? multiplyMatrix(m, [own.w, 0, 0, own.h, own.x, own.y]) : m, g.matrix);
    let fill: Prim | null = null;
    if (g.linear) {
      const [x1, y1, x2, y2] = [g.at("x1", "0%"), g.at("y1", "0%"), g.at("x2", "100%"), g.at("y2", "0%")];
      const [ax, ay] = apply(toPage, x1, y1);
      const [bx, by] = apply(toPage, x2, y2);
      // Lines of one colour run across the gradient, and must still after the transform.
      const [ox, oy] = apply(toPage, x1 - (y2 - y1), y1 + (x2 - x1));
      let [nx, ny] = [-(oy - ay), ox - ax];
      const len = Math.hypot(nx, ny);
      if (len > 1e-9) {
        [nx, ny] = [nx / len, ny / len];
        const d = (bx - ax) * nx + (by - ay) * ny;
        const axis = { x0: ax, y0: ay, x1: ax + nx * d, y1: ay + ny * d };
        if (Math.abs(d) > 1e-6) {
          if (!isTranslucent(g.stops)) fill = { type: "gradient", ...box, radii: null, alpha: opacity, axis, stops: g.stops.map((s) => ({ ...s })) };
          else fill = { type: "image", ...box, radii: null, alpha: opacity, fit: "fill", smooth: true, bytes: rasterGradient(box, g.stops, (px, py) => ((box.x + px - ax) * nx + (box.y + py - ay) * ny) / d, true) };
        }
      }
    } else {
      const inverse = invertMatrix(toPage);
      const [cx, cy, r] = [g.at("cx", "50%"), g.at("cy", "50%"), g.at("r", "50%")];
      const [fx, fy] = [g.at("fx", String(cx)), g.at("fy", String(cy))];
      const [dx, dy] = [cx - fx, cy - fy];
      const a = dx * dx + dy * dy - r * r;
      if (inverse && a < 0) {
        fill = {
          type: "image", ...box, radii: null, alpha: opacity, fit: "fill", smooth: true,
          bytes: rasterGradient(box, g.stops, (px, py) => {
            const [ux, uy] = apply(inverse, box.x + px, box.y + py);
            const [qx, qy] = [ux - fx, uy - fy];
            const b = qx * dx + qy * dy;
            return (b - Math.sqrt(Math.max(0, b * b - a * (qx * qx + qy * qy)))) / a;
          }, true),
        };
      }
    }
    fill ??= { type: "rect", ...box, radii: null, alpha: opacity, color: g.stops[g.stops.length - 1]!.color };
    out.push({ type: "shape-clip-start", ...box, segments: path, evenOdd }, fill, { type: "shape-clip-end" });
  };

  const pushShape = (shape: VectorShape) => {
    const last = out[out.length - 1];
    if (last?.type === "vector") last.shapes.push(shape);
    else out.push({ type: "vector", x, y, w, h, alpha, userToPx: { sx: 1, sy: 1, tx: 0, ty: 0 }, shapes: [shape] });
  };

  const segmentsOf = (el: LiteElement, s: Computed): PathSegment[] => {
    const d = shapeToPath(el.tag, (n) => el.attrs[n] ?? null, (n) => lengthIn(el.attrs[n], s, axisOf(n)));
    if (!d) return [];
    try {
      return parseSvgPath(d).filter((g) => g.op !== "M" && g.op !== "L" && g.op !== "C" ? true : Number.isFinite(g.x + g.y));
    } catch {
      return [];
    }
  };

  const drawShape = (el: LiteElement, s: Computed, m: Matrix, opacity: number) => {
    const segments = segmentsOf(el, s);
    if (!segments.length) return;
    const fill = el.tag === "line" ? null : paintOf(s.fill, "#000", s);
    const width = s["stroke-width"] === undefined ? 1 : lengthIn(s["stroke-width"], s, "both");
    const stroke = width > 0 ? paintOf(s.stroke, "none", s) : null;
    if (!fill && !stroke) return;
    const box = boundsOf(mapped(segments, m));
    if (box) inked(box, stroke ? (width * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))) / 2 : 0);
    const evenOdd = s["fill-rule"] === "evenodd";
    const dash = s["stroke-dasharray"] && s["stroke-dasharray"] !== "none" ? s["stroke-dasharray"].split(/[\s,]+/).map((v) => lengthIn(v, s, "both")).filter((n) => n >= 0) : [];
    const cap = s["stroke-linecap"], join = s["stroke-linejoin"];
    const base = {
      segments, matrix: m, strokeWidth: width, evenOdd,
      cap: cap === "round" || cap === "square" ? cap : "butt", join: join === "round" || join === "bevel" ? join : "miter",
      dash: dash.some((n) => n > 0) ? dash : null,
    } as const;
    const solid = (c: Rgba): Rgba => ({ ...c, a: 1 });
    const fillAlpha = opacity * num(s["fill-opacity"], 1) * (fill && !("gradient" in fill) ? fill.color.a : 1);
    const strokeAlpha = stroke ? opacity * num(s["stroke-opacity"], 1) * stroke.color.a : 0;
    if (fill && "gradient" in fill) fillGradient(segments, m, fill.gradient, evenOdd, alpha * fillAlpha);
    else if (fill && fillAlpha > 0.001) {
      if (stroke && Math.abs(fillAlpha - strokeAlpha) < 0.001) {
        pushShape({ ...base, fill: solid(fill.color), stroke: solid(stroke.color), opacity: fillAlpha });
        return;
      }
      pushShape({ ...base, fill: solid(fill.color), stroke: null, opacity: fillAlpha });
    }
    if (stroke && strokeAlpha > 0.001) pushShape({ ...base, fill: null, stroke: solid(stroke.color), opacity: strokeAlpha });
  };

  const drawText = (el: LiteElement, m: Matrix, opacity: number, swaps: Swap[]) => {
    type Run = { text: string; s: Computed; x?: number; y?: number; dx: number; dy: number; opacity: number };
    const runs: Run[] = [];
    let at: Pick<Run, "x" | "y" | "dx" | "dy"> = { dx: 0, dy: 0 };
    const gather = (node: LiteElement, alphaHere: number) => {
      const s = styleOf(node, swaps);
      if (s.display === "none") return;
      const first = (name: string) => (node.attrs[name] === undefined ? undefined : lengthIn(node.attrs[name]!.trim().split(/[\s,]+/)[0], s, axisOf(name)));
      const [px, py] = [first("x"), first("y")];
      at = { ...at, ...(px !== undefined ? { x: px } : {}), ...(py !== undefined ? { y: py } : {}), dx: at.dx + (first("dx") ?? 0), dy: at.dy + (first("dy") ?? 0) };
      for (const c of node.children) {
        if (c.kind === "element") {
          if (c.tag === "tspan" || c.tag === "a") gather(c, alphaHere * num(ctx.styles.get(c)?.opacity, 1));
          else if (c.tag === "textpath") unsupported("<textPath>");
          continue;
        }
        let text = c.text.replace(/\s+/g, " ");
        if (!runs.length || runs[runs.length - 1]!.text.endsWith(" ")) text = text.replace(/^ /, "");
        if (!text) continue;
        runs.push({ text, s, ...at, opacity: alphaHere });
        at = { dx: 0, dy: 0 };
      }
    };
    gather(el, opacity);
    if (!runs.length) return;
    runs[runs.length - 1]!.text = runs[runs.length - 1]!.text.trimEnd();

    const fonts = runs.map((r) => fontOf(ctx.m, r.s));
    const spacing = runs.map((r) => toPx(r.s["letter-spacing"], num(r.s["font-size"], 16)) ?? 0);
    const widths = runs.map((r, i) => ctx.m.width(r.text, fonts[i]!) + spacing[i]! * [...r.text].length);
    // Upright and evenly scaled text is simply drawn at its size; any other through its matrix.
    const plain = Math.abs(m[1]) + Math.abs(m[2]) < 1e-6 && m[0] > 0 && Math.abs(m[0] - m[3]) < 1e-6 * m[0];
    const scale = plain ? m[0] : 1;
    let [cx, cy] = [0, 0];
    runs.forEach((r, i) => {
      cy = (r.y ?? cy) + r.dy;
      if (r.x !== undefined || i === 0) {
        // Everything up to the next absolute position is anchored together.
        let total = 0;
        for (let k = i; k < runs.length && (k === i || runs[k]!.x === undefined); k++) total += widths[k]! + (k > i ? runs[k]!.dx : 0);
        const anchor = r.s["text-anchor"];
        cx = (r.x ?? cx) - (anchor === "middle" ? total / 2 : anchor === "end" ? total : 0);
      }
      cx += r.dx;
      const font = { ...fonts[i]!, sizePx: fonts[i]!.sizePx * scale };
      const { ascent, descent } = ctx.m.metrics(font);
      const base = r.s["dominant-baseline"];
      const drop = (base === "middle" ? 0.26 : base === "central" ? 0.35 : base === "hanging" || base === "text-before-edge" ? 0.75 : 0) * fonts[i]!.sizePx;
      const [px, py] = plain ? apply(m, cx, cy + drop) : [cx, cy + drop];
      const fill = paintOf(r.s.fill, "#000", r.s);
      const stroke = paintOf(r.s.stroke, "none", r.s);
      const w = widths[i]! * scale;
      if ((fill || stroke) && r.text && r.s.visibility !== "hidden") {
        const box = { x: px, y: py - ascent, w, h: ascent + descent };
        const corners = plain ? [[box.x, box.y], [box.x + box.w, box.y + box.h]] : [[box.x, box.y], [box.x + box.w, box.y], [box.x, box.y + box.h], [box.x + box.w, box.y + box.h]].map(([a, b]) => apply(m, a!, b!));
        for (const [a, b] of corners) inked({ x: a!, y: b!, w: 0, h: 0 });
        if (!plain) out.push({ type: "transform-start", ...box, matrix: m });
        out.push({
          type: "text", text: r.text, ...box, baseline: py, alpha: alpha * r.opacity * num(r.s["fill-opacity"], 1),
          style: {
            fontFamily: font.fontFamily, fontWeight: font.fontWeight!, bold: font.bold, italic: font.italic, fontSizePt: font.sizePx * 0.75,
            color: fill?.color ?? { r: 0, g: 0, b: 0, a: 0 }, ascent, letterSpacingPt: spacing[i]! * scale * 0.75, transform: "none", underline: false, visible: true,
            ...(stroke ? { stroke: { w: lengthIn(r.s["stroke-width"] ?? "1", r.s, "both") * scale, color: stroke.color } } : {}),
          },
        });
        if (!plain) out.push({ type: "transform-end" });
      }
      cx += widths[i]!;
    });
  };

  /** The outline `clip-path` cuts to, in px. */
  const clipOf = (s: Computed, el: LiteElement, m: Matrix): { segments: PathSegment[]; evenOdd: boolean } | null => {
    const ref = /^url\(\s*["']?#([^"')]+)/.exec(s["clip-path"] ?? "");
    const clip = ref ? ids.get(ref[1]!) : undefined;
    if (clip?.tag !== "clippath") return null;
    let base = multiplyMatrix(m, transformOf(clip.attrs.transform));
    if (clip.attrs.clippathunits === "objectBoundingBox") {
      const own = boundsOf(segmentsOf(el, s));
      if (!own) return null;
      base = multiplyMatrix(base, [own.w, 0, 0, own.h, own.x, own.y]);
    }
    const segments: PathSegment[] = [];
    let evenOdd = false;
    for (const c of clip.children) {
      if (c.kind !== "element") continue;
      const shape = c.tag === "use" ? target(c) : c;
      if (!shape || !SHAPES.has(shape.tag)) continue;
      const cs = ctx.styles.get(shape) ?? {};
      evenOdd ||= cs["clip-rule"] === "evenodd";
      segments.push(...mapped(segmentsOf(shape, cs), multiplyMatrix(base, transformOf(c.attrs.transform))));
    }
    return { segments, evenOdd };
  };

  const children = (nodes: LiteNode[], m: Matrix, opacity: number, swaps: Swap[]) => {
    for (const n of nodes) if (n.kind === "element") draw(n, m, opacity, swaps);
  };
  const within = (el: LiteElement, at: Rect, m: Matrix, opacity: number, swaps: Swap[]) => {
    const saved = view;
    view = viewBoxOf(el) ?? { w: at.w, h: at.h };
    children(el.children, multiplyMatrix(m, viewport(el, at)), opacity, swaps);
    view = saved;
  };

  const draw = (el: LiteElement, parent: Matrix, parentOpacity: number, swaps: Swap[]): void => {
    if (NOTHING.has(el.tag) || left-- <= 0) return;
    const s = styleOf(el, swaps);
    const opacity = parentOpacity * num(s.opacity, 1);
    if (s.display === "none" || opacity <= 0.001) return;
    const m = multiplyMatrix(parent, transformOf(el.attrs.transform));
    if (el.attrs.mask && el.attrs.mask !== "none") unsupported("mask");
    if (el.attrs.filter && el.attrs.filter !== "none") unsupported("filter");
    const clip = clipOf(s, el, m);
    if (clip) {
      const box = boundsOf(clip.segments);
      if (!box) return;
      out.push({ type: "shape-clip-start", ...box, ...clip });
    }
    const box = (): Rect => ({
      x: lengthIn(el.attrs.x, s, "x"), y: lengthIn(el.attrs.y, s, "y"),
      w: lengthIn(el.attrs.width ?? "100%", s, "x"), h: lengthIn(el.attrs.height ?? "100%", s, "y"),
    });
    if (SHAPES.has(el.tag)) {
      if (s.visibility !== "hidden") drawShape(el, s, m, opacity);
    } else if (el.tag === "text") drawText(el, m, opacity, swaps);
    else if (el.tag === "g" || el.tag === "a" || el.tag === "switch") children(el.children, m, opacity, swaps);
    else if (el.tag === "svg") within(el, box(), m, opacity, swaps);
    else if (el.tag === "use") {
      const to = target(el);
      if (to && !using.has(to)) {
        using.add(to);
        const next = [...swaps, { from: (to.parent && ctx.styles.get(to.parent)) ?? {}, to: s }];
        const { x: ux, y: uy, w: uw, h: uh } = box();
        if (to.tag === "symbol" || to.tag === "svg") within(to, { x: ux, y: uy, w: uw, h: uh }, m, opacity, next);
        else draw(to, multiplyMatrix(m, [1, 0, 0, 1, ux, uy]), opacity, next);
        using.delete(to);
      }
    } else unsupported(`<${el.tag === "foreignobject" ? "foreignObject" : el.tag}>`);
    if (clip) out.push({ type: "shape-clip-end" });
  };

  view = viewBoxOf(svg) ?? { w, h };
  children(svg.children, viewport(svg, { x, y, w, h }), 1, []);
  if (left <= 0) ctx.warnings.add(`an SVG has more than ${ctx.limits.maxShapes} elements; the rest were left out. Raise limits.maxShapes`);
  // Browsers cut an SVG at its box. (Said only when something reaches past it.)
  const reach = ink as Rect | null;
  if (reach && (reach.x < x - 0.5 || reach.y < y - 0.5 || reach.x + reach.w > x + w + 0.5 || reach.y + reach.h > y + h + 0.5)) {
    out.unshift({ type: "clip-start", x, y, w, h, radii: null });
    out.push({ type: "clip-end" });
  }
  return out;
}
