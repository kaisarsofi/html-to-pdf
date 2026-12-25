/** Backgrounds and shadows for the lite engine: CSS gradients and `box-shadow` as drawing operations. */

import type { Rgba } from "../core/color.js";
import {
  alphaOnlyBands,
  gradientAxis,
  growRadii,
  parseBoxShadows,
  parseGradient,
  resolveStops,
  shadowLayers,
  type GradientStop,
  type Radii,
  type ResolvedStop,
} from "../core/layout-math.js";
import type { Prim, Rect } from "../core/layout-types.js";
import { colorOf, fontSizeOf, type Ctx } from "./context.js";
import { NAMED_COLORS, splitOutside, toPx, type Computed } from "./css.js";
import { encodePng } from "./png.js";

const SQUARE: Radii = { tl: { x: 0, y: 0 }, tr: { x: 0, y: 0 }, br: { x: 0, y: 0 }, bl: { x: 0, y: 0 } };

export const cssColor = (c: Rgba) => `rgba(${c.r * 255}, ${c.g * 255}, ${c.b * 255}, ${c.a})`;

/** `value` with every colour written as `rgba()`: the shared parsers know no names, `hsl()` or `currentcolor`. */
function plainColors(value: string, current: Rgba): string {
  return value.replace(/url\([^)]*\)|(?:rgb|hsl)a?\([^)]*\)|#[0-9a-f]+|[a-z][a-z-]*/gi, (token) => {
    const t = token.toLowerCase();
    if (t.startsWith("url(")) return token;
    if (/^(#|rgb|hsl)/.test(t) || t === "currentcolor" || t === "transparent" || Object.prototype.hasOwnProperty.call(NAMED_COLORS, t)) return cssColor(colorOf(t, current));
    return token;
  });
}

// ---- gradients -------------------------------------------------------------------------------

/**
 * The colour at `t` of the way along the stops. CSS weights colours by their opacity, so that one
 * that fades out does not tint the other; SVG (`plain`) does not.
 */
function colorAt(stops: ResolvedStop[], t: number, plain = false): Rgba {
  if (t <= stops[0]!.pos) return stops[0]!.color;
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]!, b = stops[i]!;
    if (t > b.pos) continue;
    const f = b.pos > a.pos ? (t - a.pos) / (b.pos - a.pos) : 1;
    const alpha = a.color.a + (b.color.a - a.color.a) * f;
    const share = plain ? f : alpha ? (b.color.a * f) / alpha : 0;
    const mix = (k: "r" | "g" | "b") => a.color[k] + (b.color[k] - a.color[k]) * share;
    return { r: mix("r"), g: mix("g"), b: mix("b"), a: alpha };
  }
  return stops[stops.length - 1]!.color;
}

export const isTranslucent = (stops: ResolvedStop[]) => stops.some((s) => s.color.a < 0.999);

export function averageColor(stops: { color: Rgba }[]): Rgba {
  const mean = (k: keyof Rgba) => stops.reduce((a, s) => a + s.color[k], 0) / stops.length;
  return { r: mean("r"), g: mean("g"), b: mean("b"), a: mean("a") };
}

/** A picture of `box` with the colour that `at` (in px from the box's corner) gives each point. */
export function rasterGradient(box: Rect, stops: ResolvedStop[], at: (x: number, y: number) => number, plain = false): Uint8Array {
  // Smooth ones need few pixels, as viewers smooth them; an edge between two colours needs more.
  const sharp = stops.some((s, i) => i > 0 && s.pos - stops[i - 1]!.pos < 0.01);
  const scale = Math.min(2, (sharp ? 800 : 160) / Math.max(box.w, box.h, 1));
  const w = Math.max(2, Math.round(box.w * scale));
  const h = Math.max(2, Math.round(box.h * scale));
  // The colours once, then looked up.
  const ramp = Array.from({ length: 1025 }, (_, i) => {
    const c = colorAt(stops, i / 1024, plain);
    return [c.r * 255, c.g * 255, c.b * 255, c.a * 255];
  });
  const rows = new Uint8Array(h * (1 + w * 4));
  let k = 0;
  for (let j = 0; j < h; j++) {
    k++; // no filter
    for (let i = 0; i < w; i++) {
      const t = at(((i + 0.5) * box.w) / w, ((j + 0.5) * box.h) / h);
      const c = ramp[Math.round(Math.min(1, Math.max(0, t || 0)) * 1024)]!;
      for (let n = 0; n < 4; n++) rows[k++] = Math.round(c[n]!);
    }
  }
  return encodePng(w, h, rows);
}

/** `at 30% 20px`, as px from the box's corner. */
function centerOf(prefix: string, w: number, h: number, em: number): [number, number] {
  const words = /\bat\s+(.+)$/i.exec(prefix)?.[1]!.trim().toLowerCase().split(/\s+/) ?? [];
  let x: number | null = null;
  let y: number | null = null;
  for (const word of words) {
    if (word === "left") x = 0;
    else if (word === "right") x = w;
    else if (word === "top") y = 0;
    else if (word === "bottom") y = h;
    else if (word === "center") continue;
    else if (x === null && words.indexOf(word) === 0) x = toPx(word, em, w);
    else y = toPx(word, em, h);
  }
  return [x ?? w / 2, y ?? h / 2];
}

/** A radial gradient's radii: `circle closest-side`, `40px`, or by default an ellipse to the farthest corner. */
function radiiFrom(prefix: string, cx: number, cy: number, w: number, h: number, em: number): [number, number] {
  const shape = prefix.replace(/\bat\s.*$/i, "").trim().toLowerCase();
  const sizes = shape.split(/\s+/).filter((v) => /^[\d.]/.test(v));
  const sx = toPx(sizes[0], em, w);
  if (sx !== null) return [sx, toPx(sizes[1], em, h) ?? sx];
  const pick = shape.includes("closest") ? Math.min : Math.max;
  const dx = pick(Math.abs(cx), Math.abs(w - cx));
  const dy = pick(Math.abs(cy), Math.abs(h - cy));
  const side = shape.includes("-side");
  if (shape.includes("circle")) {
    const r = side ? pick(dx, dy) : Math.hypot(dx, dy);
    return [r, r];
  }
  return side ? [dx, dy] : [dx * Math.SQRT2, dy * Math.SQRT2];
}

const TURN: Record<string, number> = { deg: 360, grad: 400, rad: Math.PI * 2, turn: 1 };

/** One layer of `background-image`, or null when it is not a gradient. Colours already plain. */
function gradientPrims(layer: string, box: Rect, radii: Radii | null, alpha: number, em: number): Prim[] | null {
  const m = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/is.exec(layer);
  if (!m) return null;
  const kind = m[2]!.toLowerCase();
  const args = splitOutside(m[3]!, ",").map((a) => a.trim());
  const prefix = /^rgba\(/.test(args[0] ?? "") ? "" : args.shift()!;
  const parsed: GradientStop[] = [];
  for (const arg of args) {
    const stop = /^(rgba\([^)]*\))\s*(.*)$/.exec(arg);
    if (!stop) continue;
    const color = colorOf(stop[1]);
    // `red 0 20%` is red at both places.
    for (const p of stop[2] ? stop[2].split(/\s+/) : [null]) {
      const turn = p && /^(-?[\d.]+)(deg|grad|rad|turn)$/.exec(p);
      const px = p === null || turn || p.endsWith("%") ? null : toPx(p, em);
      const percent = turn ? (Number(turn[1]) / TURN[turn[2]!]!) * 100 : p?.endsWith("%") ? parseFloat(p) : null;
      parsed.push({ color, pos: percent ?? px, posUnit: percent !== null ? "%" : px !== null ? "px" : null });
    }
  }
  if (parsed.length < 2) return [];

  const { w, h } = box;
  let line: number;
  let at: (x: number, y: number) => number;
  let axis: { x0: number; y0: number; x1: number; y1: number } | null = null;
  if (kind === "linear") {
    const g = parseGradient(layer);
    const a = gradientAxis(w, h, { angleDeg: g?.angleDeg ?? 180, corner: g?.corner ?? null });
    line = a.length || 1;
    axis = { x0: box.x + a.x0, y0: box.y + a.y0, x1: box.x + a.x1, y1: box.y + a.y1 };
    const [ux, uy] = [(a.x1 - a.x0) / line, (a.y1 - a.y0) / line];
    at = (x, y) => ((x - a.x0) * ux + (y - a.y0) * uy) / line;
  } else {
    const [cx, cy] = centerOf(prefix, w, h, em);
    if (kind === "radial") {
      const [rx, ry] = radiiFrom(prefix, cx, cy, w, h, em);
      line = rx || 1;
      at = (x, y) => Math.hypot((x - cx) / (rx || 0.01), (y - cy) / (ry || 0.01));
    } else {
      line = 1;
      const from = /\bfrom\s+(-?[\d.]+)(deg|grad|rad|turn)/i.exec(prefix);
      const start = from ? Number(from[1]) / TURN[from[2]!.toLowerCase()]! : 0;
      at = (x, y) => {
        const t = Math.atan2(x - cx, cy - y) / (Math.PI * 2) - start;
        return t - Math.floor(t);
      };
    }
  }

  let stops = resolveStops(parsed, line);
  if (m[1]) {
    // Repeated to fill the line; a pattern too fine to see is left as one run of it.
    const first = stops[0]!.pos;
    const span = stops[stops.length - 1]!.pos - first;
    if (span > 0.004) {
      const from = Math.floor((0 - first) / span);
      const copies = Math.ceil((1 - first) / span) - from;
      stops = Array.from({ length: copies }, (_, i) => stops.map((s) => ({ color: s.color, pos: s.pos + (from + i) * span }))).flat();
    }
  }

  if (axis) {
    const flat = isTranslucent(stops) ? alphaOnlyBands(stops) : null;
    // Bands only where their edges cannot be seen; a picture otherwise.
    if (flat && (flat.maxAlpha <= 0.12 || flat.bands.length <= 4)) return flat.maxAlpha < 0.005 ? [] : [{ type: "alpha-gradient", ...box, radii, alpha, color: flat.color, shape: "linear", axis, bands: flat.bands }];
    if (!isTranslucent(stops)) {
      // Only what lies on the line, with the exact colours at its ends.
      const inside = stops.filter((s) => s.pos > 0 && s.pos < 1);
      const list = [{ pos: 0, color: colorAt(stops, 0) }, ...inside, { pos: 1, color: colorAt(stops, 1) }];
      return [{ type: "gradient", ...box, radii, alpha, axis, stops: list }];
    }
  }
  return [{ type: "image", ...box, radii, alpha, bytes: rasterGradient(box, stops, at), fit: "fill", smooth: true }];
}

/** Pictures of gradients already made, as cards tend to repeat them. */
const pictures = new WeakMap<Ctx["styles"], Map<string, Uint8Array>>();

/** The `background-image` layers of a box, bottom first. */
export function backgroundPrims(ctx: Ctx, s: Computed, box: Rect, radii: Radii | null, alpha: number): Prim[] {
  const value = s["background-image"];
  if (!value || value === "none") return [];
  const out: Prim[] = [];
  const layers = splitOutside(plainColors(value, colorOf(s.color ?? "#000")), ",").map((l) => l.trim());
  let made = pictures.get(ctx.styles);
  if (!made) pictures.set(ctx.styles, (made = new Map()));
  for (const layer of layers.reverse()) {
    const prims = gradientPrims(layer, box, radii, alpha, fontSizeOf(s));
    if (!prims) {
      if (layer !== "none") ctx.warnings.add("background images are not drawn in lite mode; use an <img>");
      continue;
    }
    for (const p of prims) {
      if (p.type === "image") {
        const key = `${layer}|${box.w.toFixed(1)}|${box.h.toFixed(1)}`;
        const had = made.get(key);
        if (had) p.bytes = had;
        else made.set(key, p.bytes!);
      }
      out.push(p);
    }
  }
  return out;
}

/** For `background-clip: text`: one colour that stands in for the gradient. */
export function textFill(s: Computed): Rgba | null {
  const layer = splitOutside(plainColors(s["background-image"] ?? "", colorOf(s.color ?? "#000")), ",")[0]!.trim();
  const colors = [...layer.matchAll(/rgba\([^)]*\)/g)].map((c) => ({ color: colorOf(c[0]) }));
  if (colors.length) return averageColor(colors);
  const flat = colorOf(s["background-color"]);
  return flat.a > 0 ? flat : null;
}

// ---- shadows ---------------------------------------------------------------------------------

/** `box-shadow`, to go under the box; the first shadow is on top. */
export function shadowPrims(ctx: Ctx, s: Computed, box: Rect, radii: Radii | null, alpha: number): Prim[] {
  const value = s["box-shadow"];
  if (!value || value === "none") return [];
  const current = colorOf(s.color ?? "#000");
  const px = plainColors(value, current).replace(/(-?[\d.]+)(r?em|pt|pc|mm|cm|in)\b/g, (v) => `${toPx(v, fontSizeOf(s)) ?? 0}px`);
  const out: Prim[] = [];
  for (const sh of parseBoxShadows(px).reverse()) {
    if (sh.inset) {
      ctx.warnings.add("inset box-shadows are not drawn in lite mode");
      continue;
    }
    if (sh.color.a <= 0.001 || box.w + sh.spread * 2 <= 0 || box.h + sh.spread * 2 <= 0) continue;
    if (sh.blur < 0.5 && !sh.dx && !sh.dy && sh.spread > 0) {
      const side = { w: sh.spread, kind: "solid", color: sh.color };
      out.push({
        type: "border", x: box.x - sh.spread, y: box.y - sh.spread, w: box.w + sh.spread * 2, h: box.h + sh.spread * 2,
        radii: radii && growRadii(radii, sh.spread), alpha, sides: [side, side, side, side],
      });
      continue;
    }
    // The darker and wider, the more steps it takes to look smooth.
    const steps = Math.min(24, Math.max(4, Math.round(Math.min(sh.blur * 2, sh.color.a * 64))));
    // Steps lie on top of each other, which adds up to less than their sum: each makes up for it.
    let under = 0;
    // A blur rounds corners too, more so further out (fitted to a blurred square corner).
    const sigma = sh.blur / 2;
    const own = radii ? Math.max(0, (radii.tl.x + radii.tr.x + radii.br.x + radii.bl.x) / 4 + sh.spread) : 0;
    const even = !radii || [radii.tl, radii.tr, radii.br, radii.bl].every((r) => Math.abs(r.x - radii.tl.x) < 1 && Math.abs(r.y - radii.tl.x) < 1);
    const layers = shadowLayers(sh.blur, sh.color.a, steps).reverse().map((l) => {
      const step = Math.min(1, l.alpha / Math.max(1 - under, 0.001));
      under += l.alpha;
      return { grow: sh.spread + l.grow, alpha: step, ...(even && sigma > 0.25 ? { round: Math.hypot(own, Math.max(0, 1.9 * sigma + 0.6 * l.grow)) } : {}) };
    });
    out.push({
      type: "shadow", ...box, radii: radii ?? SQUARE, dx: sh.dx, dy: sh.dy,
      layers: layers.reverse(), color: { ...sh.color, a: 1 }, alpha, cutout: true,
    });
  }
  return out;
}
