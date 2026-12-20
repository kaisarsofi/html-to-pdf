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
  canvas ||= doc.createElement("canvas");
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
