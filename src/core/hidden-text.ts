/**
 * Invisible text over words drawn as pictures (see raster-text.ts), so copy, search and screen
 * readers find them in every viewer.
 *
 * Text in a PDF needs a font, and these words have none: that is why they are pictures. The text
 * is drawn in a Type 3 font made here whose glyphs are empty and whose ToUnicode map says which
 * characters they stand for. It is drawn in rendering mode 3 (invisible), stretched over the
 * picture. Each font holds 256 characters; a document with more gets more fonts.
 */

import {
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  type PDFDocument,
  type PDFPage,
  type PDFRef,
} from "pdf-lib";

type Font = { ref: PDFRef; chars: string[]; codes: Map<string, number> };

const GLYPH_WIDTH = 500; // in 1/1000 em: every glyph is half an em wide

const hex2 = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
function utf16Hex(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) out += s.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
  return out;
}

export function createHiddenText(pdfDoc: PDFDocument) {
  const fonts: Font[] = [];
  const fontNames = new WeakMap<PDFPage, Map<PDFRef, PDFName>>();

  const codeOf = (ch: string): { font: Font; code: number } => {
    for (const font of fonts) {
      const code = font.codes.get(ch);
      if (code !== undefined) return { font, code };
    }
    let font = fonts[fonts.length - 1];
    if (!font || font.chars.length >= 256) {
      font = { ref: pdfDoc.context.nextRef(), chars: [], codes: new Map() };
      fonts.push(font);
    }
    const code = font.chars.length;
    font.chars.push(ch);
    font.codes.set(ch, code);
    return { font, code };
  };

  const nameOn = (page: PDFPage, ref: PDFRef): PDFName => {
    let names = fontNames.get(page);
    if (!names) fontNames.set(page, (names = new Map()));
    let name = names.get(ref);
    if (!name) {
      name = page.node.newFontDictionary("H2PHidden", ref);
      names.set(ref, name);
    }
    return name;
  };

  /**
   * Draws `text` invisibly over the box with its left edge at `x`, its baseline at `y`, filling
   * `width` (all in PDF points), at `size` points.
   */
  function draw(page: PDFPage, text: string, x: number, y: number, width: number, size: number): void {
    // PDF text is in visual order: viewers reverse right-to-left runs back when copying. A word
    // of only right-to-left letters (Arabic, Hebrew) is therefore stored reversed.
    const rtl = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u.test(text) && !/[A-Za-z\u00C0-\u024F\u0370-\u052F\u3040-\u9FFF\uAC00-\uD7AF]/u.test(text);
    const chars = rtl ? [...text].reverse() : [...text];
    if (!chars.length || width <= 0 || size <= 0) return;
    // Consecutive characters in the same font are one run.
    const runs: { font: Font; codes: number[] }[] = [];
    for (const ch of chars) {
      const { font, code } = codeOf(ch);
      const last = runs[runs.length - 1];
      if (last && last.font === font) last.codes.push(code);
      else runs.push({ font, codes: [code] });
    }
    const natural = (chars.length * GLYPH_WIDTH * size) / 1000;
    const op = (name: PDFOperatorNames | string, args: unknown[] = []) =>
      PDFOperator.of(name as PDFOperatorNames, args as never);
    // Inside q/Q: the rendering mode and scaling are graphics state, which ET does not reset.
    page.pushOperators(
      op(PDFOperatorNames.PushGraphicsState),
      op(PDFOperatorNames.BeginText),
      op(PDFOperatorNames.SetTextRenderingMode, [PDFNumber.of(3)]),
      op(PDFOperatorNames.SetTextHorizontalScaling, [PDFNumber.of((width / natural) * 100)]),
      op(PDFOperatorNames.SetTextMatrix, [1, 0, 0, 1, x, y].map((n) => PDFNumber.of(n))),
    );
    for (const run of runs) {
      page.pushOperators(
        op(PDFOperatorNames.SetFontAndSize, [nameOn(page, run.font.ref), PDFNumber.of(size)]),
        op(PDFOperatorNames.ShowText, [PDFHexString.of(run.codes.map(hex2).join(""))]),
      );
    }
    page.pushOperators(op(PDFOperatorNames.EndText), op(PDFOperatorNames.PopGraphicsState));
  }

  /** Writes the fonts used. Call once, after the last page is drawn. */
  function finish(): void {
    if (!fonts.length) return;
    const ctx = pdfDoc.context;
    const glyph = ctx.register(ctx.flateStream(`${GLYPH_WIDTH} 0 d0`));
    for (const font of fonts) {
      const n = font.chars.length;
      const names = font.chars.map((_, i) => PDFName.of(`g${i}`));
      const charProcs = ctx.obj({});
      names.forEach((name) => charProcs.set(name, glyph));
      const lines: string[] = [];
      for (let i = 0; i < n; i += 100) {
        const block = font.chars.slice(i, i + 100);
        lines.push(`${block.length} beginbfchar`);
        block.forEach((ch, j) => lines.push(`<${hex2(i + j)}> <${utf16Hex(ch)}>`));
        lines.push("endbfchar");
      }
      const cmap = [
        "/CIDInit /ProcSet findresource begin",
        "12 dict begin",
        "begincmap",
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
        "/CMapName /Adobe-Identity-UCS def",
        "/CMapType 2 def",
        "1 begincodespacerange",
        "<00> <FF>",
        "endcodespacerange",
        ...lines,
        "endcmap",
        "CMapName currentdict /CMap defineresource pop",
        "end",
        "end",
      ].join("\n");
      const toUnicode = ctx.register(ctx.flateStream(cmap));
      const dict = ctx.obj({
        Type: "Font",
        Subtype: "Type3",
        FontBBox: [0, 0, GLYPH_WIDTH, 1000],
        FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        CharProcs: charProcs,
        Encoding: ctx.obj({ Type: "Encoding", Differences: [0, ...names] }),
        FirstChar: 0,
        LastChar: n - 1,
        Widths: new Array(n).fill(GLYPH_WIDTH),
        ToUnicode: toUnicode,
        Resources: ctx.obj({}),
      });
      ctx.assign(font.ref, dict);
    }
  }

  return { draw, finish };
}
