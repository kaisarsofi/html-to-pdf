/**
 * text-draw.ts
 *
 * Draws one styled run of text onto a PDF page. Shared by both writers.
 *
 * It never throws on a character the run's font cannot draw: such a character
 * goes to a face that can (the family's other-range faces, then the fallbacks),
 * and only if none can does it become '?' with a warning.
 */

import {
  beginText,
  endText,
  popGraphicsState,
  setFillingRgbColor,
  setFontAndSize,
  setTextMatrix,
  showText,
  PDFName,
  pushGraphicsState,
  rgb,
  setCharacterSpacing,
  setLineWidth,
  setStrokingRgbColor,
  setTextRenderingMode,
  TextRenderingMode,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import type { FontRegistry, RunStyle } from "./font-registry.js";

/** Each page's resource name for each font, so a word does not search the page's fonts again. */
const fontNames = new WeakMap<PDFPage, Map<PDFFont, PDFName>>();
function fontNameOn(page: PDFPage, font: PDFFont): PDFName {
  let names = fontNames.get(page);
  if (!names) fontNames.set(page, (names = new Map()));
  let name = names.get(font);
  if (!name) {
    name = page.node.newFontDictionary(font.name, font.ref);
    names.set(font, name);
  }
  return name;
}

export type DrawRun = RunStyle & {
  text: string;
  fontSizePt: number;
  color: { r: number; g: number; b: number; a?: number };
};

export type DrawExtras = {
  opacity?: number;
  letterSpacingPt?: number;
  /** The width the browser gave this text; letter spacing is adjusted so the text fills it. */
  targetWidthPt?: number;
  /** An outline around the glyphs (-webkit-text-stroke), in points. */
  stroke?: { widthPt: number; color: { r: number; g: number; b: number } };
  /** Small capitals: lowercase letters ("lower") or all letters ("all") drawn as smaller capitals. */
  smallCaps?: "lower" | "all";
};

/** How big a synthesised small capital is, relative to the font size (what browsers use). */
const SMALL_CAP = 0.7;

/**
 * @param x left edge, PDF points
 * @param y baseline, PDF points (origin bottom-left)
 */
export function drawRunText(
  page: PDFPage,
  fonts: FontRegistry,
  run: DrawRun,
  x: number,
  y: number,
  extras: DrawExtras = {},
): void {
  const main = fonts.resolve(run);
  const color = rgb(run.color.r, run.color.g, run.color.b);
  let spacing = extras.letterSpacingPt || 0;

  // Group consecutive characters by the face that draws them (and, for small caps, their size).
  const parts: { font: PDFFont; text: string; size: number }[] = [];
  let size = run.fontSizePt;
  const push = (font: PDFFont, ch: string) => {
    const last = parts[parts.length - 1];
    if (last && last.font === font && last.size === size) last.text += ch;
    else parts.push({ font, text: ch, size });
  };
  for (const raw of run.text) {
    let ch = raw;
    size = run.fontSizePt;
    if (extras.smallCaps) {
      const upper = raw.toUpperCase();
      const lower = upper !== raw;
      if (lower || (extras.smallCaps === "all" && raw.toLowerCase() !== raw)) {
        size = run.fontSizePt * SMALL_CAP;
        if (upper.length === 1) ch = upper;
      }
    }
    const cp = ch.codePointAt(0)!;
    if (fonts.canDraw(main, cp)) {
      push(main, ch);
      continue;
    }
    const other = fonts.fallbackFor(run, cp);
    if (other) {
      push(other, ch);
    } else {
      fonts.warnings.push(
        `html-to-pdf: no font can draw "${ch}" (U+${cp.toString(16).toUpperCase()}); drew "?" instead.`,
      );
      push(main, "?");
    }
  }

  // Width fitting. The PDF font is rarely the page's own font, so the same word
  // comes out a little wider or narrower than on screen. When the caller knows
  // the width the browser gave this text, spread the difference across its
  // letters so every word still fills exactly its on-screen box. Skipped when
  // the difference is large (a different script, say), where it would distort.
  const chars = parts.reduce((n, part) => n + [...part.text].length, 0);
  if (extras.targetWidthPt && chars > 1) {
    const natural =
      parts.reduce(
        (w, part) => w + part.font.widthOfTextAtSize(part.text, part.size),
        0,
      ) +
      spacing * chars;
    const ratio = natural / extras.targetWidthPt;
    if (
      ratio > 0.7 &&
      ratio < 1.4 &&
      Math.abs(natural - extras.targetWidthPt) > 0.2
    ) {
      spacing += (extras.targetWidthPt - natural) / chars;
    }
  }

  if (spacing) page.pushOperators(setCharacterSpacing(spacing));
  // -webkit-text-stroke: fill and outline (render mode 2), or only the outline over a transparent fill (1).
  const stroke = extras.stroke;
  if (stroke) {
    const c = stroke.color;
    page.pushOperators(
      pushGraphicsState(),
      setTextRenderingMode(run.color.a === 0 ? TextRenderingMode.Outline : TextRenderingMode.FillAndOutline),
      setStrokingRgbColor(c.r, c.g, c.b),
      setLineWidth(stroke.widthPt),
    );
  }
  const opaque = extras.opacity === undefined || extras.opacity >= 1;
  for (const { font, text, size: partSize } of parts) {
    if (opaque) {
      // Straight to the content stream: what drawText writes for one line, without re-checking
      // its options and searching the page's font list for every word.
      page.pushOperators(
        pushGraphicsState(),
        beginText(),
        setFillingRgbColor(run.color.r, run.color.g, run.color.b),
        setFontAndSize(fontNameOn(page, font), partSize),
        setTextMatrix(1, 0, 0, 1, x, y),
        showText(font.encodeText(text)),
        endText(),
        popGraphicsState(),
      );
      x += font.widthOfTextAtSize(text, partSize) + spacing * [...text].length;
      continue;
    }
    page.drawText(text, {
      x,
      y,
      size: partSize,
      font,
      color,
      ...(extras.opacity !== undefined && extras.opacity < 1
        ? { opacity: extras.opacity }
        : {}),
    });
    x +=
      font.widthOfTextAtSize(text, partSize) + spacing * [...text].length;
  }
  if (stroke) page.pushOperators(popGraphicsState());
  if (spacing) page.pushOperators(setCharacterSpacing(0));
}
