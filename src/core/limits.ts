/**
 * How much a document may ask of the process that writes it. Every limit has a safe default, and can
 * be raised, lowered or switched off with `Infinity`. They belong to whoever calls the library: a
 * layout from a browser cannot change them.
 */

export type LayoutLimits = {
  /** Size of the layout's JSON, once unpacked, when it is given as bytes. Default 50 MB. */
  maxLayoutBytes?: number;
  /** Pages the PDF may have. Default 1,000. */
  maxPages?: number;
  /** Document width in CSS px. Default 20,000. */
  maxWidth?: number;
  /** Document height in CSS px. Default 2,000,000. */
  maxHeight?: number;
  /** Drawing operations: words, boxes, borders, images. Default 200,000. */
  maxPrims?: number;
  /** Shapes in one vector drawing (an SVG). In lite, elements in one SVG. Default 20,000. */
  maxShapes?: number;
  /**
   * Entries in each of the layout's other lists: text styles, fields, headings, link targets, forced
   * page breaks, repeated table headers, keywords, and the lines of one paragraph. Default 100,000.
   */
  maxEntries?: number;
  /** Characters in one piece of text: an unbroken run, or a value of `fields`. Default 10,000. */
  maxTextLength?: number;
  /**
   * Characters in each short text: title, heading, header, footer, watermark, alt text, metadata.
   * Default 2,000.
   */
  maxLabelLength?: number;
  /** Characters in a link's address. Default 4,000. */
  maxLinkLength?: number;
  /** Decoded bytes of all images together. Default 50 MB. */
  maxImageBytes?: number;
  /**
   * Pixels of all PNG images together, once decoded (a PNG is decoded to be embedded; a JPEG is
   * not). A small PNG can claim to be 20000 × 20000 and take seconds to decode. In lite, pixels of
   * one image. Default 100 million.
   */
  maxImagePixels?: number;
  /** Fonts a layout may bring. Default 64. */
  maxFonts?: number;
  /** Bytes of all of a layout's font files together. Default 30 MB. */
  maxFontBytes?: number;
  /** Bytes one WOFF or WOFF2 font may unpack to: a small file can claim gigabytes. Default 200 MB. */
  maxUnpackedFontBytes?: number;
};

const MB = 1024 * 1024;

export const DEFAULT_LIMITS: Readonly<Required<LayoutLimits>> = Object.freeze({
  maxLayoutBytes: 50 * MB,
  maxPages: 1000,
  maxWidth: 20_000,
  maxHeight: 2_000_000,
  maxPrims: 200_000,
  maxShapes: 20_000,
  maxEntries: 100_000,
  maxTextLength: 10_000,
  maxLabelLength: 2_000,
  maxLinkLength: 4_000,
  maxImageBytes: 50 * MB,
  maxImagePixels: 100_000_000,
  maxFonts: 64,
  maxFontBytes: 30 * MB,
  maxUnpackedFontBytes: 200 * MB,
});

/** The largest request body the server helpers accept unless told otherwise. */
export const DEFAULT_MAX_BODY_BYTES = 30 * MB;

/**
 * `value`, or `fallback` when it is left out. Anything but a number of 0 or more is a mistake in the
 * caller's setup, and is reported rather than read as "no limit".
 */
export function limitOf(name: string, value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !(value >= 0)) {
    const got = typeof value === "string" ? JSON.stringify(value) : String(value);
    throw new RangeError(`html-to-pdf: ${name} must be a number of 0 or more, or Infinity for no limit (got ${got})`);
  }
  return value;
}

/** Every limit, with the default for those left out of all of `given`. Later ones win. */
export function resolveLimits(...given: (LayoutLimits | undefined)[]): Required<LayoutLimits> {
  const out: Required<LayoutLimits> = { ...DEFAULT_LIMITS };
  for (const limits of given) {
    for (const key of Object.keys(DEFAULT_LIMITS) as (keyof LayoutLimits)[]) {
      out[key] = limitOf(`limits.${key}`, limits?.[key], out[key]);
    }
  }
  return out;
}

/** Thrown for a layout that will not be rendered: it is malformed, or over a limit. */
export class LayoutError extends Error {
  constructor(message: string) {
    super(`html-to-pdf: invalid layout: ${message}`);
    this.name = "LayoutError";
  }
}
