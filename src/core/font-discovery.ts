/**
 * font-discovery.ts
 *
 * Reads the fonts a page declares. DOM only, and free of pdf-lib, so the measuring half of the
 * library (which runs in the page) stays small.
 */

export type FontSource = {
  /** CSS family name to match, e.g. 'Inter'. */
  family: string;
  /** 400, 'bold', or a range like "100 900" for a variable font. */
  weight?: number | string;
  style?: "normal" | "italic" | string;
  /** Where to fetch the font file (TTF, OTF, WOFF or WOFF2). */
  url?: string;
  /** The font file itself, if already in hand. */
  bytes?: ArrayBuffer | Uint8Array;
  /** The `unicode-range` the face was declared with, if any. */
  unicodeRange?: string;
};

/**
 * Reads the `@font-face` rules the page already declared and turns them into
 * font sources: the page has already told the browser where its fonts live, so
 * ask the page rather than making the caller repeat itself.
 *
 * Cross-origin stylesheets throw on `.cssRules` access; those are skipped, and
 * a caller can always pass the font explicitly instead.
 */
export function discoverWebFonts(doc: Document = document): FontSource[] {
  const found: FontSource[] = [];
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // cross-origin stylesheet: not readable, not an error
    }
    for (const rule of Array.from(rules)) {
      if (rule.type !== CSSRule.FONT_FACE_RULE) continue;
      const style = (rule as CSSFontFaceRule).style;
      const family = style
        .getPropertyValue("font-family")
        .replace(/^["']|["']$/g, "");
      const url = matchFontUrl(style.getPropertyValue("src"));
      if (!family || !url) continue;
      const range = style.getPropertyValue("unicode-range").trim();
      found.push({
        family,
        weight: style.getPropertyValue("font-weight") || 400,
        style: style.getPropertyValue("font-style") || "normal",
        url: new URL(url, (sheet as CSSStyleSheet).href || doc.baseURI).href,
        ...(range ? { unicodeRange: range } : {}),
      });
    }
  }
  return found;
}

/**
 * The font file to embed from a `src` list: TTF or OTF, then WOFF, then WOFF2 (the order needs
 * the least decoding). Variable fonts are fine: they are embedded at the weight the text uses.
 */
function matchFontUrl(src: string): string | null {
  const candidates = [
    ...String(src || "").matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g),
  ].map((m) => m[1]!);
  return (
    candidates.find((u) => /\.(ttf|otf)(\?|#|$)/i.test(u)) ??
    candidates.find((u) => /\.woff(\?|#|$)/i.test(u)) ??
    candidates.find((u) => /\.woff2(\?|#|$)/i.test(u)) ??
    // next/font and some CDNs serve fonts without an extension; the format() hint names them
    candidates.find((u) => !/\.(eot|svg)(\?|#|$)/i.test(u) && !/^data:(?!font|application\/(x-)?font)/i.test(u)) ??
    null
  );
}

/**
 * What the page declares that cannot be embedded, so the caller can be told once
 * how to get exact text instead of a silent substitution.
 */
export function discoverUnembeddableFonts(doc: Document = document): string[] {
  const families = new Set<string>();
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) {
      if (rule.type !== CSSRule.FONT_FACE_RULE) continue;
      const style = (rule as CSSFontFaceRule).style;
      const family = style
        .getPropertyValue("font-family")
        .replace(/^["']|["']$/g, "");
      const src = style.getPropertyValue("src");
      if (family && /url\(/i.test(src) && !matchFontUrl(src))
        families.add(family);
    }
  }
  return [...families];
}


/**
 * The faces worth sending for a document that uses these characters. A web font is often split into
 * one file per script (`next/font` declares seven for Inter); a file for a script the document does
 * not contain would only make the upload bigger. A family's main faces are always kept, as is a
 * family made only of script files.
 */
export function facesForText(fonts: FontSource[], codePoints: Set<number>): FontSource[] {
  const isMain = (f: FontSource) => unicodeRangeCovers(f.unicodeRange, 0x41);
  const withMain = new Set(fonts.filter(isMain).map((f) => f.family.toLowerCase()));
  const used = [...codePoints];
  return fonts.filter(
    (f) =>
      isMain(f) ||
      !withMain.has(f.family.toLowerCase()) ||
      used.some((cp) => unicodeRangeCovers(f.unicodeRange, cp)),
  );
}

/** Whether a CSS `unicode-range` descriptor includes a code point. No range means every code point. */
export function unicodeRangeCovers(
  range: string | undefined,
  codePoint: number,
): boolean {
  if (!range) return true;
  for (const part of range.split(",")) {
    const m = part.trim().match(/^U\+([0-9A-F?]+)(?:-([0-9A-F]+))?$/i);
    if (!m) continue;
    if (m[1]!.includes("?")) {
      const lo = parseInt(m[1]!.replace(/\?/g, "0"), 16);
      const hi = parseInt(m[1]!.replace(/\?/g, "F"), 16);
      if (codePoint >= lo && codePoint <= hi) return true;
    } else {
      const lo = parseInt(m[1]!, 16);
      const hi = m[2] ? parseInt(m[2], 16) : lo;
      if (codePoint >= lo && codePoint <= hi) return true;
    }
  }
  return false;
}

