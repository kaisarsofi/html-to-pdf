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
  /** Where to fetch the font file (ttf, otf or woff; not woff2). */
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
 * TTF/OTF, then WOFF. WOFF2 is deliberately not matched: pdf-lib's font subsetter
 * cannot read it (it fails asynchronously, which would hang the export), and most
 * web fonts that are WOFF2-only (next/font, Google Fonts) are variable fonts too.
 * See `fontWarnings` for what a caller is told.
 */
function matchFontUrl(src: string): string | null {
  const candidates = [
    ...String(src || "").matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g),
  ].map((m) => m[1]!);
  return (
    candidates.find((u) => /\.(ttf|otf)(\?|#|$)/i.test(u)) ??
    candidates.find((u) => /\.woff(\?|#|$)/i.test(u)) ??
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

