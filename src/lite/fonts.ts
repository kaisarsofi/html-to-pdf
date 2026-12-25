/**
 * Measuring text for the lite engine. It asks the PDF writer's own font registry, on a scratch
 * document, so a word is measured in exactly the face it will be drawn in: a given font's nearest
 * weight, the PDF's built-in Helvetica, Times or Courier, or a fallback font for a character.
 */

import { PDFDocument, type PDFFont } from "pdf-lib";
import { classifyFamily, type FontSource, type RunStyle } from "../core/font-registry.js";
import { loadBundledInter } from "../fonts/bundled.js";
import { createRegistry } from "../fonts/runtime.js";

export type FontStyle = RunStyle & { sizePx: number; smallCaps?: boolean };

export type Measurer = {
  /** The family the PDF will use for a CSS `font-family` list. */
  familyFor(list: string): string;
  /** Embeds what `items` need. Everything measured later must have been in them. */
  prepare(items: { style: RunStyle; text: string }[]): Promise<void>;
  /** Width in px, letter spacing not included. */
  width(text: string, style: FontStyle): number;
  /** Ascent, descent and `line-height: normal`, in px. */
  metrics(style: FontStyle): { ascent: number; descent: number; normal: number };
  /** Families asked for that were not given, so another was used. */
  missing: Set<string>;
  /** To hand to the writer. */
  fonts: FontSource[];
  fallbackFonts: FontSource[];
};

/** Names the PDF's built-in fonts stand in for: metric twins of Arial, Times New Roman and Courier New. */
const BUILT_IN =
  /^(-apple-system|blinkmacsystemfont|system-ui|ui-(sans-serif|serif|monospace|rounded)|sans-serif|serif|monospace|cursive|fantasy|arial|helvetica|helvetica neue|liberation sans|times|times new roman|liberation serif|courier|courier new|liberation mono)$/;

/** ascent, descent and line gap of the built-in fonts, as fractions of the size (Arial's and so on). */
const BUILT_IN_METRICS = {
  sans: { ascent: 0.905, descent: 0.212, gap: 0.033 },
  serif: { ascent: 0.891, descent: 0.216, gap: 0.042 },
  mono: { ascent: 0.833, descent: 0.3, gap: 0 },
};

/** Text whose width is not the sum of its characters': marks, and scripts whose letters join or reorder. */
const SHAPED = /[\u0300-\u036F\u0590-\u109F\u1700-\u18AF\u1900-\u1CFF\uA800-\uABFF\uFB1D-\uFDFF\uFE70-\uFEFC]/;

/** As the writer draws them (see core/text-draw.ts). */
const SMALL_CAP = 0.7;

const clean = (name: string) => name.trim().replace(/^["']|["']$/g, "");

type Parsed = { ascent: number; descent: number; lineGap?: number; unitsPerEm: number };
const parsedOf = (font: PDFFont) => (font as unknown as { embedder?: { font?: Parsed } }).embedder?.font;

export async function createMeasurer(options: {
  fonts?: FontSource[];
  fallbackFonts?: FontSource[];
  fontkit?: unknown;
  /** false: no bundled Noto Sans for characters nothing else has */
  bundledFallback?: boolean;
  /** every font-family list the document uses */
  families: Iterable<string>;
}): Promise<Measurer> {
  const fonts = (options.fonts ?? []).filter((f) => f.bytes);
  const fallbackFonts = (options.fallbackFonts ?? []).filter((f) => f.bytes);
  const known = new Map(fonts.map((f) => [f.family.toLowerCase(), f.family]));
  const missing = new Set<string>();

  // Inter is bundled: loaded when a document asks for it before any font that is there.
  if (!known.has("inter")) {
    for (const list of options.families) {
      const first = list.split(",").map((n) => clean(n).toLowerCase()).find((n) => known.has(n) || n === "inter" || BUILT_IN.test(n));
      if (first !== "inter") continue;
      const inter = await loadBundledInter();
      fonts.push(...inter.fonts);
      fallbackFonts.push(...inter.fallbackFonts);
      known.set("inter", "Inter");
      break;
    }
  }

  const registry = createRegistry(await PDFDocument.create(), {
    fonts,
    fallbackFonts,
    ...(options.fontkit ? { fontkit: options.fontkit } : {}),
    ...(options.bundledFallback === false ? { bundledFallback: false } : {}),
  });

  const familyCache = new Map<string, string>();
  const styleKey = (s: RunStyle) => `${s.fontFamily}|${s.fontWeight}|${s.italic}`;
  const charCache = new Map<string, Map<string, number>>();
  const metricCache = new Map<string, { ascent: number; descent: number; gap: number }>();

  /** Width of one character at size 1. The writer applies no kerning, so widths simply add up. */
  const charWidth = (ch: string, style: RunStyle, cache: Map<string, number>): number => {
    let w = cache.get(ch);
    if (w === undefined) {
      const cp = ch.codePointAt(0)!;
      const main = registry.resolve(style);
      const font = registry.canDraw(main, cp) ? main : registry.fallbackFor(style, cp);
      try {
        w = (font ?? main).widthOfTextAtSize(font ? ch : "?", 1000) / 1000;
      } catch {
        w = 0.5;
      }
      cache.set(ch, w);
    }
    return w;
  };

  /** The same for text that must be shaped: measured face by face, as the writer draws it. */
  const shapedWidth = (text: string, style: RunStyle): number => {
    const main = registry.resolve(style);
    let width = 0;
    let part = "";
    let face = main;
    const flush = () => {
      if (part) width += face.widthOfTextAtSize(part, 1000) / 1000;
      part = "";
    };
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      const font = registry.canDraw(main, cp) ? main : registry.fallbackFor(style, cp);
      if ((font ?? main) !== face) flush();
      face = font ?? main;
      part += font ? ch : "?";
    }
    flush();
    return width;
  };

  return {
    familyFor(list) {
      let found = familyCache.get(list);
      if (found === undefined) {
        const names = list.split(",").map(clean).filter(Boolean);
        for (const name of names) {
          const n = name.toLowerCase();
          if (known.has(n)) found = known.get(n)!;
          else if (BUILT_IN.test(n)) found = n;
          else if (name === names[0]) missing.add(name);
          if (found) break;
        }
        // Nothing usable in the list: the closest built-in kind by name.
        found ??= { sans: "sans-serif", serif: "serif", mono: "monospace" }[classifyFamily(list)];
        familyCache.set(list, found);
      }
      return found;
    },
    prepare: (items) => registry.prepareText(items.map(({ style, text }) => ({ run: style, text }))),
    width(text, style) {
      const key = styleKey(style);
      let cache = charCache.get(key);
      if (!cache) charCache.set(key, (cache = new Map()));
      if (!style.smallCaps && SHAPED.test(text)) {
        let width = cache.get(text);
        if (width === undefined) {
          width = shapedWidth(text, style);
          if (text.length <= 64) cache.set(text, width);
        }
        return width * style.sizePx;
      }
      let width = 0;
      for (const ch of text) {
        const upper = style.smallCaps ? ch.toUpperCase() : ch;
        width += upper !== ch && upper.length === 1 ? charWidth(upper, style, cache) * SMALL_CAP : charWidth(ch, style, cache);
      }
      return width * style.sizePx;
    },
    metrics(style) {
      const key = styleKey(style);
      let m = metricCache.get(key);
      if (!m) {
        const f = parsedOf(registry.resolve(style));
        m = f?.unitsPerEm && f.ascent
          ? {
              ascent: f.ascent / f.unitsPerEm,
              descent: -f.descent / f.unitsPerEm,
              gap: (f.lineGap ?? 0) / f.unitsPerEm,
            }
          : BUILT_IN_METRICS[classifyFamily(style.fontFamily)];
        metricCache.set(key, m);
      }
      const px = style.sizePx;
      // In whole pixels, as Chrome has them.
      const ascent = Math.round(m.ascent * px);
      const descent = Math.round(m.descent * px);
      return { ascent, descent, normal: ascent + descent + Math.round(m.gap * px) };
    },
    missing,
    fonts,
    fallbackFonts,
  };
}
