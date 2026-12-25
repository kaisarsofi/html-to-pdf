/**
 * Words no font can draw. The PDF can only draw a character with a font that has it, and the fonts
 * a web page uses for Arabic, Chinese, Thai or emoji are usually the computer's own, which a
 * page cannot read. The browser can still draw them, correctly shaped, so a word that may lack a
 * font is also drawn here into a small high-resolution picture. The writer uses the picture only
 * when no font it has covers every character (with the text attached, for copy and search), and
 * real text otherwise.
 */

import { BUNDLED_COVERAGE } from "../fonts/data/coverage.js";

/** Whether the bundled fallback fonts or the PDF standard fonts have the code point. */
export function bundledCovers(cp: number): boolean {
  const r = BUNDLED_COVERAGE;
  let lo = 0;
  let hi = r.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < r[mid * 2]!) hi = mid - 1;
    else if (cp > r[mid * 2 + 1]!) lo = mid + 1;
    else return true;
  }
  return false;
}

/** Invisible or joining characters that never decide whether a word needs a font. */
const IGNORABLE = /[\s\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/u;

/** Whether some character of `text` is not known to be drawable by a font the PDF will have. */
export function mayNeedRaster(text: string, alsoCovered?: (cp: number) => boolean): boolean {
  for (const ch of text) {
    if (IGNORABLE.test(ch)) continue;
    const cp = ch.codePointAt(0)!;
    if (bundledCovers(cp)) continue;
    if (alsoCovered?.(cp)) continue;
    return true;
  }
  return false;
}

export type RasterStyle = {
  /** CSS `font` shorthand */
  font: string;
  color: string;
  letterSpacing: string;
  direction: "ltr" | "rtl";
};

let canvas: HTMLCanvasElement | null = null;

/**
 * One canvas for all the words of a document. Never one from another document: each export
 * measures its own copy of the page, and a canvas whose document is gone draws no shadows.
 */
function canvasIn(doc: Document): HTMLCanvasElement {
  if (canvas?.ownerDocument !== doc) canvas = doc.createElement("canvas");
  return canvas!;
}

/**
 * Draws `text` the size of its box (CSS px), its baseline `ascent` px below the top, at `scale`
 * device pixels per CSS px. Returns PNG bytes, or null if the browser cannot.
 */
export function rasterizeWord(
  doc: Document,
  text: string,
  style: RasterStyle,
  box: { w: number; h: number },
  ascent: number,
  scale: number,
): Uint8Array | null {
  const w = Math.max(1, Math.ceil(box.w * scale));
  const h = Math.max(1, Math.ceil(box.h * scale));
  if (w * h > 16_000_000) return null;
  const canvas = canvasIn(doc);
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.font = style.font;
  ctx.fillStyle = style.color;
  ctx.textBaseline = "alphabetic";
  ctx.direction = style.direction;
  ctx.textAlign = style.direction === "rtl" ? "right" : "left";
  const c = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if ("letterSpacing" in c && style.letterSpacing && style.letterSpacing !== "normal") c.letterSpacing = style.letterSpacing;
  ctx.fillText(text, style.direction === "rtl" ? box.w : 0, ascent);
  try {
    const url = canvas.toDataURL("image/png");
    const b64 = url.slice(url.indexOf(",") + 1);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export type Shadow = { dx: number; dy: number; blur: number; color: string };

/** The computed `text-shadow` as a list (painted last to first), or [] for none. */
export function parseTextShadow(value: string): Shadow[] {
  if (!value || value === "none") return [];
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  const out: Shadow[] = [];
  for (const part of parts) {
    const color = /([a-z-]+\([^)]*\)|#[0-9a-f]{3,8}\b|\b(?:transparent|currentcolor|[a-z]+)\b(?![\d.]))/i.exec(part.replace(/-?[\d.]+px/g, " "));
    const lengths = [...part.matchAll(/(-?[\d.]+)px/g)].map((m) => parseFloat(m[1]!));
    if (lengths.length < 2) continue;
    out.push({ dx: lengths[0]!, dy: lengths[1]!, blur: Math.max(0, lengths[2] ?? 0), color: color ? color[1]!.trim() : "black" });
  }
  return out;
}

/**
 * The text's shadows, without the text, as a picture covering `box` grown by `pad` on every side.
 * The browser draws them, so the blur is the real one; the text itself stays real text.
 */
export function rasterizeShadows(
  doc: Document,
  text: string,
  style: RasterStyle,
  box: { w: number; h: number },
  ascent: number,
  shadows: Shadow[],
  scale: number,
): { bytes: Uint8Array; pad: number } | null {
  const pad = Math.ceil(Math.max(...shadows.map((s) => s.blur * 1.5 + Math.max(Math.abs(s.dx), Math.abs(s.dy)))) + 1);
  const W = box.w + pad * 2;
  const H = box.h + pad * 2;
  const w = Math.max(1, Math.ceil(W * scale));
  const h = Math.max(1, Math.ceil(H * scale));
  if (w * h > 16_000_000) return null;
  const canvas = canvasIn(doc);
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.font = style.font;
  ctx.fillStyle = "#000";
  ctx.textBaseline = "alphabetic";
  ctx.direction = style.direction;
  ctx.textAlign = style.direction === "rtl" ? "right" : "left";
  const c = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if ("letterSpacing" in c && style.letterSpacing && style.letterSpacing !== "normal") c.letterSpacing = style.letterSpacing;
  // The text is drawn out of the picture and only its shadow is shifted into it. Shadow offsets
  // and blur are in device pixels, untouched by the transform.
  const away = W + 10;
  for (const s of [...shadows].reverse()) {
    ctx.shadowColor = s.color;
    ctx.shadowBlur = s.blur * scale;
    ctx.shadowOffsetX = (s.dx + away) * scale;
    ctx.shadowOffsetY = s.dy * scale;
    ctx.fillText(text, pad - away + (style.direction === "rtl" ? box.w : 0), pad + ascent);
  }
  try {
    const url = canvas.toDataURL("image/png");
    const bin = atob(url.slice(url.indexOf(",") + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, pad };
  } catch {
    return null;
  }
}
