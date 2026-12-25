/**
 * page-breaker.ts
 *
 * For the layout-preserving mode. The page is NOT re-flowed: every element keeps
 * the position it has on screen, and the document is simply cut into page-sized
 * slices. All the intelligence is in choosing where to cut: never through a line
 * of text, an image, or a block marked as unbreakable. Pure and DOM-free.
 */

import { LayoutError } from "./limits.js";

/** The longest side a PDF page can have, in points (200 in): the format's own limit, which no option raises. */
export const MAX_PAGE_PT = 14400;

/**
 * A vertical band a cut should not land inside. `soft`: a card, only protected while small.
 * `keep`: a heading kept with what follows it (dropped when keep-with-next is turned off).
 */
export type AvoidBand = {
  top: number;
  bottom: number;
  soft?: boolean;
  keep?: boolean;
};

export type PageBreakInput = {
  totalHeight: number;
  pageHeight: number;
  avoid?: AvoidBand[];
  minFill?: number;
  softMaxRatio?: number;
  /** Positions where a new page must start. */
  forced?: number[];
  /**
   * Regions that, when a page starts inside them, get `height` of the page reserved at its top
   * (for a repeated table header). A page starts "inside" when `from < start < to`.
   */
  repeats?: { from: number; to: number; height: number; id: number }[];
  /** Throw rather than plan more pages than this (a guard against absurd input on a server). */
  maxPages?: number;
};

export type PagePlan = {
  /** page i covers [cuts[i], cuts[i+1]) */
  cuts: number[];
  /** per page: the repeat drawn at its top (an index into `repeats`), or null */
  repeat: (number | null)[];
};

/**
 * Heights are in the same unit (CSS px). `avoid` are vertical bands a cut
 *   must not land inside. `minFill` is the least fraction of a page a slice may
 *   be shortened to in order to dodge a band; past it, the band is cut anyway
 *   (a band taller than most of a page cannot be kept whole). A `soft` band (a
 *   card, say) is only protected while it is at most `softMaxRatio` of a page
 *   tall (default 0.35): a small card should stay whole, a huge section may split.
 * Returns cut positions including 0 and totalHeight; page i covers [cuts[i], cuts[i+1]).
 */
export function computePageBreaks(input: PageBreakInput): number[] {
  return planPages(input).cuts;
}

/**
 * Like `computePageBreaks`, and also honours forced breaks and reserves room for repeated table
 * headers. Forced breaks win over everything: a page always ends at one.
 */
export function planPages({
  totalHeight,
  pageHeight,
  avoid = [],
  minFill = 0.5,
  softMaxRatio = 0.35,
  forced = [],
  repeats = [],
  maxPages = Infinity,
}: PageBreakInput): PagePlan {
  if (!(pageHeight > 0))
    throw new Error("page-breaker: pageHeight must be positive.");
  const cuts = [0];
  const repeat: (number | null)[] = [];
  const EPS = 0.5;
  const usable = avoid.filter((a) => {
    const h = a.bottom - a.top;
    return (
      h > 0 &&
      (a.soft ? h <= pageHeight * softMaxRatio : h < pageHeight * minFill * 2)
    );
  });
  const breaks = [...new Set(forced)]
    .filter((f) => f > EPS && f < totalHeight - EPS)
    .sort((a, b) => a - b);
  let start = 0;

  const repeatAt = (pos: number): number | null => {
    for (const r of repeats) {
      if (pos > r.from + EPS && pos < r.to - EPS && r.height < pageHeight * 0.5)
        return r.id;
    }
    return null;
  };

  for (;;) {
    if (cuts.length > maxPages) {
      throw new LayoutError(`the document would have more than ${maxPages} pages, the limit; raise limits.maxPages`);
    }
    const rep = start > 0 ? repeatAt(start) : null;
    const reserved = rep === null ? 0 : repeats.find((r) => r.id === rep)!.height;
    const room = pageHeight - reserved;
    repeat.push(rep);
    const forcedCut = breaks.find((f) => f > start + EPS && f <= start + room + EPS);
    if (forcedCut !== undefined) {
      cuts.push(forcedCut);
      start = forcedCut;
      continue;
    }
    if (totalHeight - start <= room + EPS) break;

    const target = start + room;
    let cut = target;

    for (let guard = 0; guard < 1000; guard++) {
      let moved: number | null = null;
      for (const band of usable) {
        if (band.top < cut - EPS && band.bottom > cut + EPS) {
          moved = moved === null ? band.top : Math.min(moved, band.top);
        }
      }
      if (moved === null) break;
      cut = moved;
      if (cut <= start + room * minFill) {
        cut = target;
        break;
      }
    }

    if (cut <= start + EPS) cut = target; // always make progress
    cuts.push(cut);
    start = cut;
  }

  cuts.push(Math.max(totalHeight, start));
  return { cuts, repeat };
}
