/**
 * wire.ts
 *
 * The serialised layout: what `extractLayout()` returns in the browser and `renderLayout()` accepts
 * on a server. Plain JSON (binary resources as base64), versioned, and checked on the way in, because
 * on a server it arrives from a client and must be treated as untrusted input.
 */

import type { StructTag } from "./tagging.js";
import type { PdfConfig } from "../config.js";
import type { FontSource } from "./font-registry.js";
import type {
  FieldBox,
  Heading,
  Layout,
  Prim,
  RepeatBand,
  TextInfo,
  TextPrim,
} from "./layout-types.js";
import type { AvoidBand } from "./page-breaker.js";
import { FIELD_NAME } from "./layout-types.js";

export const LAYOUT_FORMAT = "html-to-pdf/layout";
export const LAYOUT_VERSION = 1;

/** A font as sent in a layout: the file's bytes, base64. */
export type SerializedFont = {
  family: string;
  weight?: number | string;
  style?: string;
  unicodeRange?: string;
  /** base64 */
  data: string;
};

/** The options a layout carries for the side that renders it. All of it plain data. */
const STRUCT_ROLES = new Set([
  "Document", "Part", "Art", "Sect", "Div", "BlockQuote", "Caption", "P", "H", "H1", "H2", "H3", "H4", "H5", "H6",
  "L", "LI", "Lbl", "LBody", "Table", "THead", "TBody", "TFoot", "TR", "TH", "TD", "Figure", "Span", "Link",
]);

export type LayoutConfig = Pick<
  PdfConfig,
  "page" | "links" | "metadata" | "outline" | "bundledFallbackFont" | "tagged"
>;

/**
 * A word of text in a serialised layout. Its style is `styles[s]`, its baseline is `y + ascent` of
 * that style, and its opacity is 1 unless `alpha` says otherwise.
 */
export type WireTextPrim = Omit<TextPrim, "style" | "baseline" | "alpha" | "raster"> & {
  s: number;
  alpha?: number;
};

/** A drawing operation in a serialised layout. */
export type WirePrim = Exclude<Prim, TextPrim> | WireTextPrim;

/** A band a page break must not cut: [top, bottom], plus 1 for a card (soft) or 2 for keep-with-next. */
export type WireBand = [number, number] | [number, number, 1 | 2];

/**
 * A measured document, ready to be written as a PDF anywhere. Produced by `extractLayout()` in the
 * browser; `JSON.stringify` it to send it. Geometry is in CSS px from the top-left of the element.
 */
export type PdfLayout = {
  format: typeof LAYOUT_FORMAT;
  version: typeof LAYOUT_VERSION;
  width: number;
  height: number;
  prims: WirePrim[];
  /** the text styles words refer to */
  styles: TextInfo[];
  /**
   * Values several prims share. A prim's `radii`, `sides` or `color` given as a number is an
   * index into this list.
   */
  shared: unknown[];
  avoid: WireBand[];
  /** each paragraph's lines, flattened [top0, bottom0, top1, bottom1, ...] */
  paragraphs: number[][];
  breaks: number[];
  repeats: RepeatBand[];
  anchors: Record<string, number>;
  headings: Heading[];
  /** structure elements of a tagged PDF (when extracted with `tagged: true`) */
  tags?: StructTag[];
  /** elements marked `data-pdf-field`, whose text the server can set (`renderLayout({ fields })`) */
  fields?: FieldBox[];
  notes: string[];
  /** found while measuring (fonts that cannot be embedded, blocked images) */
  warnings: string[];
  /** the page's `<title>` and `<html lang>` */
  title?: string;
  language?: string;
  /** the options the PDF was requested with; the renderer may override them */
  config: LayoutConfig;
  fonts: SerializedFont[];
  fallbackFonts: SerializedFont[];
  /** the renderer adds its own copy of the bundled Inter (the page uses Inter but cannot embed it) */
  bundledInter: boolean;
  /** image bytes by key, base64; image prims point here with `ref` */
  images: Record<string, string>;
};

// ---- base64 -------------------------------------------------------------------------------------

type BufferLike = {
  from(data: Uint8Array | string, encoding?: string): Uint8Array & {
    toString(encoding: string): string;
  };
};
const NodeBuffer = (globalThis as { Buffer?: BufferLike }).Buffer;

export function bytesToBase64(bytes: Uint8Array): string {
  if (NodeBuffer) return NodeBuffer.from(bytes).toString("base64");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  if (NodeBuffer) {
    // A copy, not a view: Node's Buffer shares a pooled ArrayBuffer, and pdf-lib's JPEG reader
    // reads `bytes.buffer` from offset 0, so a view would hand it someone else's bytes.
    return new Uint8Array(NodeBuffer.from(base64, "base64"));
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Decoded size of a base64 string, without decoding it. */
/** PNG or JPEG, from an image's first bytes; null for anything else. */
function imageKind(b: Uint8Array): "png" | "jpeg" | null {
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  return null;
}

const base64Size = (s: string) =>
  Math.floor((s.length * 3) / 4) - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0);

// ---- encode (browser) ---------------------------------------------------------------------------

/** Font bytes: given, or fetched from the font's URL. */
async function fontBytes(src: FontSource): Promise<Uint8Array> {
  if (src.bytes)
    return src.bytes instanceof Uint8Array ? src.bytes : new Uint8Array(src.bytes);
  const res = await fetch(src.url!);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function serializeFonts(
  list: FontSource[],
  warnings: string[],
): Promise<SerializedFont[]> {
  const out = await Promise.all(
    list.map(async (src): Promise<SerializedFont | null> => {
      try {
        const bytes = await fontBytes(src);
        return {
          family: src.family,
          ...(src.weight !== undefined ? { weight: src.weight } : {}),
          ...(src.style !== undefined ? { style: src.style } : {}),
          ...(src.unicodeRange ? { unicodeRange: src.unicodeRange } : {}),
          data: bytesToBase64(bytes),
        };
      } catch (err) {
        warnings.push(
          `html-to-pdf: could not read font "${src.family}" (${src.url ?? "inline bytes"}): ${err instanceof Error ? err.message : String(err)}. A standard font is used instead.`,
        );
        return null;
      }
    }),
  );
  return out.filter((f): f is SerializedFont => f !== null);
}

/** Rounds every number to 0.001 (CSS px, colours, opacities), except transform matrices. */
export function round(value: unknown, key = ""): unknown {
  if (typeof value === "number") return Math.round(value * 1000) / 1000;
  if (key === "matrix") return value;
  if (Array.isArray(value)) return value.map((v) => round(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = round(v, k);
    return out;
  }
  return value;
}

/**
 * The prims as sent: each distinct image once in a keyed table, each distinct text style once in
 * `styles`, numbers rounded, and nothing that can be worked out again on the other side.
 */
/** Prim fields whose (often repeated) values are sent once, in `shared`. */
const SHARED_KEYS = ["radii", "sides", "color"] as const;

export function encodePrims(prims: Prim[]): {
  prims: WirePrim[];
  styles: TextInfo[];
  shared: unknown[];
  images: Record<string, string>;
} {
  const shared: unknown[] = [];
  const sharedIndex = new Map<string, number>();
  const intern = (p: WirePrim): WirePrim => {
    const out = p as Record<string, unknown>;
    for (const key of SHARED_KEYS) {
      const v = out[key];
      if (!v || typeof v !== "object") continue;
      const json = JSON.stringify(v);
      let i = sharedIndex.get(json);
      if (i === undefined) {
        i = shared.length;
        shared.push(v);
        sharedIndex.set(json, i);
      }
      out[key] = i;
    }
    return p;
  };
  const imageKeys = new Map<Uint8Array, string>();
  const images: Record<string, string> = {};
  const keyOf = (bytes: Uint8Array): string => {
    let key = imageKeys.get(bytes);
    if (!key) {
      key = `i${imageKeys.size}`;
      imageKeys.set(bytes, key);
      images[key] = bytesToBase64(bytes);
    }
    return key;
  };
  const styleIndex = new Map<string, number>();
  const styles: TextInfo[] = [];
  const out = prims.map((p): WirePrim => {
    if (p.type === "text") {
      const style = round(p.style) as TextInfo;
      const key = JSON.stringify(style);
      let s = styleIndex.get(key);
      if (s === undefined) {
        s = styles.length;
        styles.push(style);
        styleIndex.set(key, s);
      }
      const { style: _style, baseline: _baseline, alpha, raster, ...rest } = p;
      return {
        ...(round(rest) as Omit<WireTextPrim, "s" | "alpha">),
        s,
        ...(alpha < 0.999 ? { alpha: Math.round(alpha * 1000) / 1000 } : {}),
        ...(raster ? { rasterRef: keyOf(raster) } : {}),
      };
    }
    if (p.type === "image" && p.bytes) {
      const { bytes, src: _src, ...rest } = p;
      return intern({ ...(round(rest) as typeof rest), ref: keyOf(bytes) });
    }
    return intern(round(p) as WirePrim);
  });
  return { prims: out, styles, shared, images };
}

export function encodeBands(bands: AvoidBand[]): WireBand[] {
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return bands.map((b) =>
    b.soft ? [r(b.top), r(b.bottom), 1] : b.keep ? [r(b.top), r(b.bottom), 2] : [r(b.top), r(b.bottom)],
  );
}

// ---- decode (anywhere) --------------------------------------------------------------------------

export function deserializeFonts(list: SerializedFont[]): FontSource[] {
  return list.map((f) => ({
    family: f.family,
    ...(f.weight !== undefined ? { weight: f.weight } : {}),
    ...(f.style !== undefined ? { style: f.style } : {}),
    ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {}),
    bytes: base64ToBytes(f.data),
  }));
}

/** The layout the writer draws: image refs replaced by their decoded bytes (shared per image). */
export function toLayout(wire: PdfLayout): Layout {
  const decoded = new Map<string, Uint8Array>();
  const bytesOf = (ref: string): Uint8Array | undefined => {
    let bytes = decoded.get(ref);
    if (!bytes) {
      const data = wire.images[ref];
      if (data === undefined) return undefined;
      bytes = base64ToBytes(data);
      decoded.set(ref, bytes);
    }
    return bytes;
  };
  const prims = wire.prims.map((wp): Prim => {
    let p = wp;
    if (SHARED_KEYS.some((k) => typeof (p as Record<string, unknown>)[k] === "number")) {
      const copy = { ...p } as Record<string, unknown>;
      for (const k of SHARED_KEYS) {
        if (typeof copy[k] === "number") copy[k] = wire.shared[copy[k] as number];
      }
      p = copy as unknown as WirePrim;
    }
    if (p.type === "text") {
      const { s, alpha, rasterRef, ...rest } = p;
      const style = wire.styles[s]!;
      const raster = rasterRef !== undefined ? bytesOf(rasterRef) : undefined;
      return { ...rest, style, baseline: p.y + style.ascent, alpha: alpha ?? 1, ...(raster ? { raster } : {}) };
    }
    if (p.type !== "image" || !p.ref) return p;
    const bytes = bytesOf(p.ref);
    if (!bytes) return p;
    const { ref: _ref, src: _src, ...rest } = p;
    return { ...rest, bytes };
  });
  return {
    prims,
    avoid: wire.avoid.map(([top, bottom, kind]) => ({
      top,
      bottom,
      ...(kind === 1 ? { soft: true } : kind === 2 ? { keep: true } : {}),
    })),
    paragraphs: wire.paragraphs,
    width: wire.width,
    height: wire.height,
    notes: wire.notes,
    breaks: wire.breaks,
    repeats: wire.repeats,
    anchors: wire.anchors,
    headings: wire.headings,
    ...(wire.tags ? { tags: wire.tags } : {}),
    ...(wire.fields ? { fields: wire.fields } : {}),
  };
}

// ---- validate (server) --------------------------------------------------------------------------

/** Caps on what a layout may contain. A layout over any of them is refused. */
export type LayoutLimits = {
  /** Default 200,000. */
  maxPrims?: number;
  /** Decoded bytes of all images together. Default 50 MB. */
  maxImageBytes?: number;
  /** Decoded bytes of all fonts together. Default 30 MB. */
  maxFontBytes?: number;
  /** Default 64. */
  maxFonts?: number;
  /** Pages the PDF may have. Default 1,000. */
  maxPages?: number;
  /** Document height in CSS px. Default 2,000,000. */
  maxHeight?: number;
  /** Size of the layout JSON, once unpacked, when it is given as bytes. Default 50 MB. */
  maxLayoutBytes?: number;
  /**
   * Pixels of all PNG images together, once decoded (a PNG is decoded to be embedded; a JPEG is
   * not). A small PNG can claim to be 20000 × 20000 and take seconds to decode. Default 100 million.
   */
  maxImagePixels?: number;
};

export const DEFAULT_LIMITS: Required<LayoutLimits> = {
  maxPrims: 200_000,
  maxImageBytes: 50 * 1024 * 1024,
  maxFontBytes: 30 * 1024 * 1024,
  maxFonts: 64,
  maxPages: 1000,
  maxHeight: 2_000_000,
  maxLayoutBytes: 50 * 1024 * 1024,
  maxImagePixels: 100_000_000,
};

/** Thrown by `validateLayout` (and so by `renderLayout`) for a layout it will not render. */
export class LayoutError extends Error {
  constructor(message: string) {
    super(`html-to-pdf: invalid layout: ${message}`);
    this.name = "LayoutError";
  }
}

const PRIM_TYPES = new Set([
  "rect",
  "gradient",
  "alpha-gradient",
  "border",
  "image",
  "text",
  "vector",
  "shadow",
  "link",
  "clip-start",
  "clip-end",
  "transform-start",
  "transform-end",
  "shape-clip-start",
  "shape-clip-end",
]);
const OPENERS: Record<string, string> = {
  "clip-start": "clip-end",
  "transform-start": "transform-end",
  "shape-clip-start": "shape-clip-end",
};
const CLOSERS = new Set(Object.values(OPENERS));
const SAFE_LINK = /^(https?:|mailto:|tel:)/i;

/** `key` is the object's own property: never `toString` or `__proto__` from its prototype. */
const hasOwn = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Every number in `value` is finite, and it nests no deeper than `depth`. */
function finiteDeep(value: unknown, depth = 8): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (depth <= 0) return false;
  if (Array.isArray(value)) return value.every((v) => finiteDeep(v, depth - 1));
  if (isObject(value))
    return Object.values(value).every((v) => finiteDeep(v, depth - 1));
  return true;
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/**
 * Checks that `input` is a layout this package can render, within `limits`, and returns it typed.
 * Throws `LayoutError` otherwise. `renderLayout` calls this itself; call it directly to reject a
 * request before doing anything else with it.
 */
export function validateLayout(
  input: unknown,
  limits: LayoutLimits = {},
): PdfLayout {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const fail = (message: string): never => {
    throw new LayoutError(message);
  };
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      fail("not valid JSON");
    }
  }
  if (!isObject(input)) return fail("not an object");
  const l = input;
  if (l.format !== LAYOUT_FORMAT)
    fail(`"format" must be "${LAYOUT_FORMAT}"`);
  if (l.version !== LAYOUT_VERSION)
    fail(
      `version ${String(l.version)} is not supported (this package reads version ${LAYOUT_VERSION}); extract and render with the same package version`,
    );
  if (!num(l.width) || (l.width as number) <= 0 || (l.width as number) > 20000)
    fail('"width" must be a positive number of CSS px (at most 20000)');
  if (!num(l.height) || (l.height as number) <= 0 || (l.height as number) > lim.maxHeight)
    fail(`"height" must be a positive number of CSS px (at most ${lim.maxHeight})`);

  // Structure tags: standard roles only (they become PDF names), parents before children.
  const tagCount = Array.isArray(l.tags) ? l.tags.length : 0;
  if (l.tags !== undefined) {
    if (!Array.isArray(l.tags) || l.tags.length > lim.maxPrims) fail('"tags" must be an array');
    (l.tags as unknown[]).forEach((t0, i) => {
      if (!isObject(t0)) fail(`tag ${i} must be an object`);
      const t = t0 as Record<string, unknown>;
      if (typeof t.role !== "string" || !STRUCT_ROLES.has(t.role))
        fail(`tag ${i}: "role" must be a standard structure type`);
      if (t.parent !== undefined && (!Number.isInteger(t.parent) || (t.parent as number) < 0 || (t.parent as number) >= i))
        fail(`tag ${i}: "parent" must index an earlier tag`);
      if (t.alt !== undefined && (typeof t.alt !== "string" || t.alt.length > 2000)) fail(`tag ${i}: "alt" must be a short string`);
    });
  }

  // Fields: elements whose text the server sets. Names as in the browser; the boxes are numbers.
  const fieldCount = Array.isArray(l.fields) ? l.fields.length : 0;
  if (l.fields !== undefined) {
    if (!Array.isArray(l.fields) || l.fields.length > 10000) fail('"fields" must be an array of at most 10000');
    (l.fields as unknown[]).forEach((f0, i) => {
      if (!isObject(f0)) fail(`field ${i} must be an object`);
      const f = f0 as Record<string, unknown>;
      if (typeof f.name !== "string" || !FIELD_NAME.test(f.name)) fail(`field ${i}: "name" must be letters, digits, _ - or .`);
      if (!["x", "y", "w", "h"].every((k) => num(f[k]))) fail(`field ${i} needs numeric "x", "y", "w" and "h"`);
      if (f.align !== "left" && f.align !== "center" && f.align !== "right") fail(`field ${i}: "align" must be left, center or right`);
    });
  }

  // Prims: known types, finite geometry, balanced scopes, safe links, bounded text.
  if (!Array.isArray(l.prims)) fail('"prims" must be an array');
  const prims = l.prims as unknown[];
  if (prims.length > lim.maxPrims)
    fail(`${prims.length} prims, more than the limit of ${lim.maxPrims}`);
  const images = isObject(l.images) ? l.images : fail('"images" must be an object');
  if (!Array.isArray(l.styles) || l.styles.length > 100000) fail('"styles" must be an array');
  const styles = l.styles as unknown[];
  styles.forEach((style, i) => {
    if (
      !isObject(style) ||
      !finiteDeep(style, 3) ||
      typeof style.fontFamily !== "string" ||
      style.fontFamily.length > 1000 ||
      !num(style.fontSizePt) ||
      (style.fontSizePt as number) <= 0 ||
      (style.fontSizePt as number) > 2000 ||
      !num(style.ascent) ||
      !num(style.letterSpacingPt) ||
      !isObject(style.color) ||
      !["r", "g", "b", "a"].every((c) => num((style.color as Record<string, unknown>)[c]))
    )
      fail(`style ${i} is not a valid text style`);
  });
  if (!Array.isArray(l.shared) || l.shared.length > lim.maxPrims)
    fail('"shared" must be an array');
  const shared = l.shared as unknown[];
  shared.forEach((v, i) => {
    if (!(isObject(v) || Array.isArray(v)) || !finiteDeep(v, 4))
      fail(`shared value ${i} must be an object or array of finite numbers`);
  });
  const scopes: string[] = [];
  prims.forEach((p0, i) => {
    let p = p0;
    if (isObject(p0)) {
      const copy: Record<string, unknown> = { ...p0 };
      for (const k of SHARED_KEYS) {
        if (typeof copy[k] !== "number") continue;
        const idx = copy[k] as number;
        if (!Number.isInteger(idx) || idx < 0 || idx >= shared.length)
          fail(`prim ${i}: "${k}" must index "shared"`);
        copy[k] = shared[idx];
      }
      p = copy;
    }
    if (!isObject(p) || typeof p.type !== "string" || !PRIM_TYPES.has(p.type))
      fail(`prim ${i} has an unknown type`);
    const prim = p as Record<string, unknown> & { type: string };
    if (!finiteDeep(prim)) fail(`prim ${i} has a non-finite number or nests too deeply`);
    if (prim.type in OPENERS) scopes.push(OPENERS[prim.type]!);
    else if (CLOSERS.has(prim.type)) {
      if (scopes.pop() !== prim.type) fail(`prim ${i} closes a scope that is not open`);
      return;
    }
    if (scopes.length > 512) fail("scopes nest deeper than 512");
    for (const k of ["x", "y", "w", "h"]) {
      if (!num(prim[k])) fail(`prim ${i} needs a numeric "${k}"`);
    }
    if (prim.tag !== undefined && (!Number.isInteger(prim.tag) || (prim.tag as number) < 0 || (prim.tag as number) >= tagCount))
      fail(`prim ${i}: "tag" must index "tags"`);
    if (prim.field !== undefined && (!Number.isInteger(prim.field) || (prim.field as number) < 0 || (prim.field as number) >= fieldCount))
      fail(`prim ${i}: "field" must index "fields"`);
    if ("place" in prim) fail(`prim ${i}: "place" is set by the server only`);
    if (prim.type === "text") {
      if (typeof prim.text !== "string" || prim.text.length > 10000)
        fail(`prim ${i}: "text" must be a string of at most 10000 characters`);
      if (!Number.isInteger(prim.s) || (prim.s as number) < 0 || (prim.s as number) >= styles.length)
        fail(`prim ${i}: text "s" must index "styles"`);
      if (prim.alpha !== undefined && !num(prim.alpha)) fail(`prim ${i}: "alpha" must be a number`);
      if (prim.rasterRef !== undefined && (typeof prim.rasterRef !== "string" || !hasOwn(images, prim.rasterRef)))
        fail(`prim ${i}: text "rasterRef" is missing from "images"`);
      if ("raster" in prim) fail(`prim ${i}: a serialised text refers to its picture with "rasterRef"`);
    } else if (prim.type === "image") {
      if ("bytes" in prim || "src" in prim)
        fail(`prim ${i}: a serialised image refers to its bytes with "ref"`);
      if (typeof prim.ref !== "string" || !hasOwn(images, prim.ref))
        fail(`prim ${i}: image "ref" is missing from "images"`);
    } else if (prim.type === "link") {
      if (typeof prim.href !== "string" || prim.href.length > 4000)
        fail(`prim ${i}: link needs an "href"`);
      if (prim.dest !== undefined) {
        if (typeof prim.dest !== "string" || prim.dest.length > 500)
          fail(`prim ${i}: link "dest" must be a short string`);
      } else if (!SAFE_LINK.test(prim.href as string)) {
        fail(`prim ${i}: only http, https, mailto and tel links are allowed`);
      }
    } else if (prim.type === "vector") {
      const shapes = prim.shapes;
      if (!Array.isArray(shapes) || shapes.length > 20000)
        fail(`prim ${i}: "shapes" must be an array of at most 20000`);
      for (const s of shapes as unknown[]) {
        if (!isObject(s) || !Array.isArray(s.segments) || !Array.isArray(s.matrix))
          fail(`prim ${i}: each shape needs "segments" and "matrix"`);
      }
    } else if (prim.type === "shape-clip-start") {
      if (!Array.isArray(prim.segments)) fail(`prim ${i}: needs "segments"`);
    } else if (prim.type === "transform-start") {
      if (!Array.isArray(prim.matrix) || prim.matrix.length !== 6)
        fail(`prim ${i}: "matrix" must have 6 numbers`);
    } else if (prim.type === "border") {
      if (!Array.isArray(prim.sides) || prim.sides.length !== 4)
        fail(`prim ${i}: "sides" must have 4 entries`);
    } else if (prim.type === "gradient") {
      if (!Array.isArray(prim.stops) || !prim.stops.length || !isObject(prim.axis))
        fail(`prim ${i}: gradient needs "stops" and "axis"`);
    } else if (prim.type === "alpha-gradient" || prim.type === "shadow") {
      const list = prim.type === "shadow" ? prim.layers : prim.bands;
      if (!Array.isArray(list) || list.length > 1000)
        fail(`prim ${i}: needs a short list of ${prim.type === "shadow" ? "layers" : "bands"}`);
    }
  });
  if (scopes.length) fail(`${scopes.length} scope(s) are never closed`);

  // Resources, within size limits.
  let imageBytes = 0;
  let pngPixels = 0;
  for (const [key, data] of Object.entries(images)) {
    if (typeof data !== "string") fail(`image "${key}" must be base64 text`);
    imageBytes += base64Size(data as string);
    // The first 24 bytes say what it is and, for a PNG, its size.
    const head = base64ToBytes((data as string).slice(0, 32));
    const kind = imageKind(head);
    if (!kind) fail(`image "${key}" is not a PNG or JPEG`);
    if (kind === "png") {
      const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
      pngPixels += view.getUint32(16) * view.getUint32(20);
    }
  }
  if (pngPixels > lim.maxImagePixels)
    fail(`PNG images total ${pngPixels} pixels, more than the limit of ${lim.maxImagePixels}`);
  if (imageBytes > lim.maxImageBytes)
    fail(`images total ${imageBytes} bytes, more than the limit of ${lim.maxImageBytes}`);
  let fontBytesTotal = 0;
  let fontCount = 0;
  for (const key of ["fonts", "fallbackFonts"] as const) {
    if (!Array.isArray(l[key])) fail(`"${key}" must be an array`);
    for (const f of l[key] as unknown[]) {
      if (!isObject(f) || typeof f.family !== "string" || typeof f.data !== "string")
        fail(`each of "${key}" needs "family" and base64 "data"`);
      fontBytesTotal += base64Size((f as { data: string }).data);
      fontCount++;
    }
  }
  if (fontCount > lim.maxFonts) fail(`${fontCount} fonts, more than the limit of ${lim.maxFonts}`);
  if (fontBytesTotal > lim.maxFontBytes)
    fail(`fonts total ${fontBytesTotal} bytes, more than the limit of ${lim.maxFontBytes}`);

  // Everything else: the right shapes.
  const bands = (key: string) => {
    const v = l[key];
    const ok =
      Array.isArray(v) &&
      v.every((b) =>
        isObject(b)
          ? Object.values(b).every((x) => typeof x !== "number" || Number.isFinite(x))
          : num(b),
      );
    if (!ok) fail(`"${key}" must be an array of numbers or bands`);
    return v as unknown[];
  };
  const avoidList = l.avoid;
  if (
    !Array.isArray(avoidList) ||
    avoidList.length > lim.maxPrims * 2 ||
    !avoidList.every(
      (b) =>
        Array.isArray(b) &&
        (b.length === 2 || (b.length === 3 && (b[2] === 1 || b[2] === 2))) &&
        num(b[0]) &&
        num(b[1]),
    )
  )
    fail('"avoid" must be a list of [top, bottom] or [top, bottom, 1 | 2]');
  if (bands("breaks").length > 10000) fail('"breaks" is too long');
  const paragraphs = l.paragraphs;
  if (
    !Array.isArray(paragraphs) ||
    paragraphs.length > lim.maxPrims ||
    !paragraphs.every((p) => Array.isArray(p) && p.length % 2 === 0 && p.length <= 20000 && p.every(num))
  )
    fail('"paragraphs" must be an array of [top, bottom, ...] line lists');
  if (bands("repeats").length > 10000) fail('"repeats" is too long');
  const headings = bands("headings");
  if (headings.length > 10000) fail('"headings" is too long');
  for (const h of headings) {
    if (!isObject(h) || !num(h.level) || !num(h.y) || typeof h.text !== "string" || h.text.length > 1000)
      fail('each heading needs "level", "y" and a short "text"');
  }
  if (!isObject(l.anchors) || !Object.values(l.anchors).every(num))
    fail('"anchors" must map ids to positions');
  if (Object.keys(l.anchors as object).length > 100000) fail('"anchors" is too long');
  for (const key of ["notes", "warnings"]) {
    if (!Array.isArray(l[key]) || !(l[key] as unknown[]).every((s) => typeof s === "string"))
      fail(`"${key}" must be an array of strings`);
  }
  if (l.title !== undefined && (typeof l.title !== "string" || l.title.length > 1000))
    fail('"title" must be a short string');
  if (l.language !== undefined && (typeof l.language !== "string" || l.language.length > 50))
    fail('"language" must be a short string');
  if (typeof l.bundledInter !== "boolean") fail('"bundledInter" must be true or false');
  validateConfig(l.config, fail);

  return l as unknown as PdfLayout;
}

/** The options a browser may ask for. Anything else in a layout's `config` is dropped, never used. */
const LAYOUT_CONFIG_KEYS = ["page", "links", "metadata", "outline", "bundledFallbackFont", "tagged"] as const;
const PAGE_KEYS = new Set([
  "size", "mode", "maxHeight", "margin", "background", "header", "footer", "watermark",
  "repeatTableHeaders", "keepHeadingsWithNext", "cssPageRule", "orphans", "widows",
]);
const METADATA_KEYS = new Set(["title", "author", "subject", "keywords", "creator", "language"]);

/**
 * Only the options a browser may choose, from a layout's `config`: page setup, links, outline,
 * metadata, tagging. Never `protect`, fonts, or anything that reaches the network or the file
 * system: those are the server's (`renderLayout({ config })`).
 */
export function browserConfig(config: LayoutConfig): LayoutConfig {
  const out: Record<string, unknown> = {};
  const c = config as Record<string, unknown>;
  for (const key of LAYOUT_CONFIG_KEYS) if (hasOwn(c, key)) out[key] = c[key];
  if (isObject(out.page)) {
    out.page = Object.fromEntries(Object.entries(out.page).filter(([k]) => PAGE_KEYS.has(k)));
  }
  if (isObject(out.metadata)) {
    out.metadata = Object.fromEntries(Object.entries(out.metadata).filter(([k]) => METADATA_KEYS.has(k)));
  }
  return out as LayoutConfig;
}

function validateConfig(config: unknown, fail: (m: string) => never): void {
  if (!isObject(config)) fail('"config" must be an object');
  const c = config as Record<string, unknown>;
  if (!finiteDeep(c, 6)) fail('"config" has a non-finite number or nests too deeply');
  for (const key of ["links", "bundledFallbackFont", "tagged"]) {
    if (c[key] !== undefined && typeof c[key] !== "boolean") fail(`"config.${key}" must be true or false`);
  }
  if (c.outline !== undefined && typeof c.outline !== "boolean" && !(num(c.outline) && (c.outline as number) >= 0 && (c.outline as number) <= 6))
    fail('"config.outline" must be true, false or a heading level');
  if (c.metadata !== undefined) {
    if (!isObject(c.metadata)) fail('"config.metadata" must be an object');
    for (const [k, v] of Object.entries(c.metadata as object)) {
      if (!METADATA_KEYS.has(k)) continue;
      const ok = k === "keywords"
        ? Array.isArray(v) && v.length <= 100 && v.every((w) => typeof w === "string" && w.length <= 200)
        : typeof v === "string" && v.length <= 1000;
      if (!ok) fail(`"config.metadata.${k}" must be a short string`);
    }
  }
  const page = c.page;
  if (page === undefined) return;
  if (!isObject(page)) fail('"config.page" must be an object');
  const p = page as Record<string, unknown>;
  if (isObject(p.size)) {
    const { width, height } = p.size as Record<string, unknown>;
    if (!num(width) || !num(height) || (width as number) < 36 || (height as number) < 36 || (width as number) > 14400 || (height as number) > 14400)
      fail('"config.page.size" must be between 36 and 14400 points each way');
  } else if (p.size !== undefined && p.size !== "A4" && p.size !== "LETTER") {
    fail('"config.page.size" must be "A4", "LETTER" or { width, height }');
  }
  const m = p.margin;
  const okMargin = (v: unknown) => v === undefined || (num(v) && (v as number) >= 0 && (v as number) <= 2000);
  if (typeof m === "number") {
    if (!okMargin(m)) fail('"config.page.margin" must be between 0 and 2000 points');
  } else if (m !== undefined) {
    if (!isObject(m) || !okMargin(m.top) || !okMargin(m.bottom) || !okMargin(m.left))
      fail('"config.page.margin" must be between 0 and 2000 points');
  }
  for (const key of ["header", "footer"]) {
    const t = p[key];
    if (t === undefined || t === null) continue;
    if (typeof t === "string") {
      if (t.length > 1000) fail(`"config.page.${key}" is too long`);
    } else if (isObject(t)) {
      for (const part of ["left", "center", "right", "fontFamily"]) {
        const v = t[part];
        if (v !== undefined && (typeof v !== "string" || v.length > 1000))
          fail(`"config.page.${key}.${part}" must be a short string`);
      }
      if (t.fontSize !== undefined && (!num(t.fontSize) || (t.fontSize as number) <= 0 || (t.fontSize as number) > 200))
        fail(`"config.page.${key}.fontSize" must be between 0 and 200`);
    } else fail(`"config.page.${key}" must be a string or an object`);
  }
  const wm = p.watermark;
  if (typeof wm === "string") {
    if (wm.length > 200) fail('"config.page.watermark" is too long');
  } else if (wm !== undefined && wm !== null) {
    if (!isObject(wm) || typeof wm.text !== "string" || wm.text.length > 200) fail('"config.page.watermark" needs a short "text"');
    const w = wm as Record<string, unknown>;
    if (w.fontSize !== undefined && (!num(w.fontSize) || (w.fontSize as number) <= 0 || (w.fontSize as number) > 1000)) fail('"config.page.watermark.fontSize" must be between 0 and 1000');
    if (w.fontFamily !== undefined && (typeof w.fontFamily !== "string" || w.fontFamily.length > 200)) fail('"config.page.watermark.fontFamily" must be a short string');
  }
}
