/**
 * page-rule.ts
 *
 * Reads the page's CSS `@page` rule (the one a print stylesheet uses for `window.print()`), so a
 * page already set up for printing gets the same paper size and margins here without repeating them.
 */

import type { PageConfig } from "../config.js";

/** Paper sizes CSS names, in points (portrait). */
const NAMED: Record<string, [number, number]> = {
  a5: [419.53, 595.28],
  a4: [595.28, 841.89],
  a3: [841.89, 1190.55],
  b5: [498.9, 708.66],
  b4: [708.66, 1000.63],
  "jis-b5": [515.91, 728.5],
  "jis-b4": [728.5, 1031.81],
  letter: [612, 792],
  legal: [612, 1008],
  ledger: [792, 1224],
};

const UNIT_PT: Record<string, number> = {
  pt: 1,
  px: 0.75,
  in: 72,
  cm: 72 / 2.54,
  mm: 72 / 25.4,
  q: 72 / 101.6,
  pc: 12,
};

/** A CSS length in points; null for anything else (percentages, `auto`, `calc()`). */
export function lengthToPt(value: string): number | null {
  const m = /^(-?[\d.]+)([a-z]*)$/i.exec(value.trim());
  if (!m) return null;
  const n = parseFloat(m[1]!);
  const unit = (m[2] || (n === 0 ? "pt" : "")).toLowerCase();
  const k = UNIT_PT[unit];
  return k === undefined || !Number.isFinite(n) ? null : n * k;
}

/** Parses an `@page` `size` value: `A4`, `letter landscape`, `210mm 297mm`, `8.5in`. */
export function parsePageSize(
  value: string,
): { width: number; height: number } | null {
  const parts = value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length || parts[0] === "auto") return null;
  let orientation: "portrait" | "landscape" | null = null;
  let named: [number, number] | null = null;
  const lengths: number[] = [];
  for (const part of parts) {
    if (part === "portrait" || part === "landscape") orientation = part;
    else if (NAMED[part]) named = NAMED[part]!;
    else {
      const pt = lengthToPt(part);
      if (pt === null || pt <= 0) return null;
      lengths.push(pt);
    }
  }
  let width: number;
  let height: number;
  if (named) [width, height] = named;
  else if (lengths.length === 1) width = height = lengths[0]!;
  else if (lengths.length === 2) [width, height] = lengths as [number, number];
  else if (orientation) [width, height] = NAMED.a4!;
  else return null;
  if (orientation === "landscape" && width < height) [width, height] = [height, width];
  if (orientation === "portrait" && width > height) [width, height] = [height, width];
  return { width, height };
}

/** The page's plain `@page` rule (not `:first`, `:left` or `:right`), for print or all media. */
/** The parts of an `@page` rule's style this reads (a CSSPageDescriptors or a CSSStyleDeclaration). */
type PageStyle = { getPropertyValue(name: string): string; cssText: string };

function findPageRules(doc: Document): PageStyle[] {
  const found: PageStyle[] = [];
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule.type === 6 /* CSSRule.PAGE_RULE */) {
        const page = rule as CSSPageRule;
        if (!page.selectorText) found.push(page.style as unknown as PageStyle);
      } else if (rule.type === 4 /* CSSRule.MEDIA_RULE */) {
        const media = (rule as CSSMediaRule).media.mediaText.toLowerCase();
        if (!media || /\b(print|all)\b/.test(media)) walk((rule as CSSMediaRule).cssRules);
      } else if (rule.type === 12 /* CSSRule.SUPPORTS_RULE */) {
        walk((rule as CSSSupportsRule).cssRules);
      }
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    const media = sheet.media?.mediaText?.toLowerCase() ?? "";
    if (media && !/\b(print|all)\b/.test(media)) continue;
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // cross-origin stylesheet
    }
    walk(rules);
  }
  return found;
}

/** `size` and margins from the page's `@page` rules, later rules winning, as page options. */
export function readPageRule(doc: Document): Pick<PageConfig, "size" | "margin"> {
  const out: Pick<PageConfig, "size" | "margin"> = {};
  const margin: { top?: number; bottom?: number; left?: number } = {};
  for (const style of findPageRules(doc)) {
    // `size` is not exposed by every engine's CSSOM, so fall back to the rule's text.
    const sizeText =
      style.getPropertyValue("size") ||
      /(?:^|;)\s*size\s*:\s*([^;]+)/i.exec(style.cssText)?.[1] ||
      "";
    const size = sizeText ? parsePageSize(sizeText) : null;
    if (size) out.size = size;
    for (const side of ["top", "bottom", "left", "right"] as const) {
      const pt = lengthToPt(style.getPropertyValue(`margin-${side}`));
      if (pt === null || pt < 0) continue;
      // Margins are symmetric left/right here; `margin-left` wins, `margin-right` fills in.
      if (side === "right") margin.left ??= pt;
      else margin[side] = pt;
    }
  }
  if (Object.keys(margin).length) out.margin = margin;
  return out;
}

/**
 * The caller's page options, with anything they left unset taken from `@page`: config first,
 * then the stylesheet, then the defaults.
 */
export function withPageRule(
  page: PageConfig | undefined,
  rule: Pick<PageConfig, "size" | "margin">,
): PageConfig | undefined {
  if (!rule.size && !rule.margin) return page;
  const out: PageConfig = { ...page };
  if (out.size === undefined && rule.size) out.size = rule.size;
  if (out.margin === undefined && rule.margin) out.margin = rule.margin;
  return out;
}
