/**
 * Lets pdf-lib embed the fonts the web actually serves: WOFF2 files, and variable fonts at the
 * weight the page uses.
 *
 * pdf-lib asks fontkit to parse a font and then to subset it. fontkit's subsetter copies each
 * glyph's raw bytes out of the `glyf` table, which is wrong in two cases:
 *
 * - **WOFF2** stores `glyf` transformed, so the raw bytes are not glyphs. The subset comes out
 *   empty or corrupt (and pdf-lib can fail in a background timer).
 * - **Variable fonts** keep only the default instance's outlines in `glyf`; the other weights
 *   are deltas in `gvar`. fontkit re-encodes simple glyphs of a variation but not composite ones.
 *
 * Both are fixed the same way: every glyph of the subset is re-encoded from its outline, which
 * fontkit computes correctly for WOFF2 and for any variation. Hinting instructions are dropped;
 * PDF viewers do not need them.
 *
 * Which variation to use travels with the font bytes: `withVariation(bytes, { wght: 600 })`
 * returns a view of the same bytes that, when pdf-lib passes it to `create`, yields that instance.
 */

import { createLru, type Lru } from "../core/lru.js";
import type { NativeFontTools } from "./native.js";
import { LayoutError } from "../core/limits.js";

type Settings = Record<string, number>;

type FontkitGlyph = {
  path: unknown;
  advanceWidth: number;
  _getMetrics(): { leftBearing: number };
};

type FontkitFont = {
  constructor: new (stream: unknown, coords: number[] | null) => FontkitFont;
  stream: { buffer: unknown; constructor: new (buffer: unknown) => { pos: number } };
  directory: { tables: Record<string, unknown>; totalCompressedSize?: number };
  layout(text: string, features?: unknown): unknown;
  fvar?: { axis: { axisTag: string; minValue: number; maxValue: number; defaultValue: number }[] };
  /** only WOFF2 fonts have it */
  _decompress?: unknown;
  _variationProcessor?: unknown;
  getGlyph(id: number): FontkitGlyph;
  createSubset(): FontkitSubset;
};

type FontkitSubset = {
  font: FontkitFont;
  glyphEncoder?: { encodeSimple(path: unknown, instructions: unknown[]): Uint8Array };
  glyf: Uint8Array[];
  loca: { offsets: number[] };
  hmtx: { metrics: { advance: number; bearing: number }[] };
  offset: number;
  _addGlyph(gid: number): number;
};

export type FontkitLike = { create(bytes: Uint8Array, postscriptName?: string): unknown };

const variations = new WeakMap<Uint8Array, Settings>();

/** The same bytes, marked so that `create` makes the given instance of a variable font. */
export function withVariation(bytes: Uint8Array, settings: Settings): Uint8Array {
  const view = bytes.subarray(0);
  variations.set(view, settings);
  return view;
}

/** Whether the font has variation axes (an `fvar` table). */
export function isVariableFont(font: unknown): boolean {
  return Boolean((font as FontkitFont).directory?.tables?.fvar);
}

/**
 * fontkit's getVariation, but keeping the font's own class and reading the original bytes, so it
 * also works for WOFF2 (whose stream is replaced by the decompressed tables once read).
 */
function instance(font: FontkitFont, original: unknown, settings: Settings): FontkitFont {
  const axes = font.fvar?.axis ?? [];
  if (!axes.length || !font.directory.tables.gvar) return font;
  const coords = axes.map((axis) => {
    const tag = axis.axisTag.trim();
    const v = settings[tag];
    return v === undefined ? axis.defaultValue : Math.max(axis.minValue, Math.min(axis.maxValue, v));
  });
  const varied = new font.constructor(new font.stream.constructor(original), coords);
  if (typeof varied._decompress === "function") {
    varyWoff2(varied, new font.constructor(new font.stream.constructor(original), null as unknown as number[]));
  }
  return varied;
}

type Point = { x: number; y: number; copy(): Point };
type PointCtor = new (onCurve: boolean, endContour: boolean, x: number, y: number) => Point;
type RawGlyph = {
  numberOfContours: number;
  points?: Point[];
  components?: { dx: number; dy: number }[];
  phantomPoints?: Point[];
};
type VariedFont = {
  _transformedGlyphs?: RawGlyph[];
  _transformGlyfTable(): void;
  _variationProcessor?: { transformPoints(gid: number, points: Point[]): void };
  hmtx: { metrics: { get(i: number): { advance: number; bearing: number } | undefined } };
};
type GlyphThis = { id: number; _font: VariedFont; _varied?: RawGlyph };

const patchedGlyphClasses = new WeakSet<object>();

/**
 * fontkit decodes a WOFF2 font's glyphs once, up front, and never applies a variation to them (a
 * composite glyph even throws). This decodes the default outlines with a plain copy of the font,
 * then applies the variation per glyph the way fontkit does for TTF: deltas for the outline's
 * points (or a composite's offsets) plus four phantom points that carry the metrics.
 */
function varyWoff2(varied: FontkitFont, plain: FontkitFont): void {
  const v = varied as unknown as VariedFont;
  const p = plain as unknown as VariedFont;
  if (!p._transformedGlyphs) p._transformGlyfTable();
  v._transformedGlyphs = p._transformedGlyphs;
  const sample = v._transformedGlyphs!.find((g) => g.points?.length)?.points?.[0];
  if (!sample) return;
  const PointClass = sample.constructor as PointCtor;
  const proto = Object.getPrototypeOf(varied.getGlyph(0)) as { _decode(this: GlyphThis): RawGlyph | undefined };
  if (patchedGlyphClasses.has(proto)) return;
  patchedGlyphClasses.add(proto);
  const original = proto._decode;
  proto._decode = function (this: GlyphThis) {
    const raw = original.call(this);
    const processor = this._font._variationProcessor;
    if (!raw || !processor || raw.numberOfContours === 0) return raw;
    if (this._varied) return this._varied;
    const metrics = this._font.hmtx.metrics.get(this.id) ?? { advance: 0, bearing: 0 };
    const minX = raw.points?.length ? Math.min(...raw.points.map((pt) => pt.x)) : 0;
    const phantom = () => [
      new PointClass(false, true, minX - metrics.bearing, 0),
      new PointClass(false, true, minX - metrics.bearing + metrics.advance, 0),
      new PointClass(false, true, 0, 0),
      new PointClass(false, true, 0, 0),
    ];
    const glyph: RawGlyph = { ...raw };
    if (raw.numberOfContours > 0 && raw.points) {
      glyph.points = raw.points.map((pt) => pt.copy());
      const points = [...glyph.points, ...phantom()];
      processor.transformPoints(this.id, points);
      glyph.phantomPoints = points.slice(-4);
    } else if (raw.components) {
      glyph.components = raw.components.map((c) => Object.assign(Object.create(Object.getPrototypeOf(c)), c));
      const points = [...glyph.components.map((c) => new PointClass(true, true, c.dx, c.dy)), ...phantom()];
      processor.transformPoints(this.id, points);
      glyph.phantomPoints = points.splice(-4, 4);
      points.forEach((pt, i) => {
        glyph.components![i]!.dx = pt.x;
        glyph.components![i]!.dy = pt.y;
      });
    }
    this._varied = glyph;
    return glyph;
  };
}

/**
 * A zero-length glyph in fontkit's own Buffer class (its encoder rejects a plain Uint8Array): an
 * empty slice of a real encoded glyph.
 */
const emptyGlyphs = new WeakMap<object, Uint8Array>();
function emptyGlyph(
  font: FontkitFont,
  encoder: { encodeSimple(path: unknown, instructions: unknown[]): Uint8Array },
): Uint8Array {
  let empty = emptyGlyphs.get(font);
  if (!empty) {
    for (let gid = 0; !empty && gid < 512; gid++) {
      const path = font.getGlyph(gid).path as { commands: unknown[] };
      if (path.commands.length) empty = encoder.encodeSimple(path, []).slice(0, 0);
    }
    emptyGlyphs.set(font, (empty ??= new Uint8Array(0)));
  }
  return empty;
}

type PathLike = {
  commands: { command: string; args: number[] }[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
};

/**
 * Writes one outline as a TrueType `glyf` entry. fontkit's own `encodeSimple` writes a flag's
 * repeat count only when a different flag follows, so a glyph whose last points share a flag
 * (the `x` of Inter) ends with a dangling repeat and decodes to garbage: that letter silently
 * vanishes from the PDF. This writes every flag out, never repeating, and rounds the coordinates
 * (a variation leaves fractions, and a `glyf` entry stores whole numbers).
 */
function encodeOutline(path: PathLike): number[] {
  const points: { x: number; y: number; onCurve: boolean }[] = [];
  const ends: number[] = [];
  for (const { command, args } of path.commands) {
    if (command === "closePath") {
      ends.push(points.length - 1);
      continue;
    }
    for (let i = 0; i < args.length; i += 2) {
      // a quadratic's first pair is its off-curve control point, every other point is on the curve
      const offCurve = command === "quadraticCurveTo" && i === 0;
      points.push({ x: Math.round(args[i]!), y: Math.round(args[i + 1]!), onCurve: !offCurve });
    }
  }
  if (points.length && ends[ends.length - 1] !== points.length - 1) ends.push(points.length - 1);

  const out: number[] = [];
  const u16 = (v: number) => out.push((v >> 8) & 255, v & 255);
  const bbox = path.bbox;
  u16(ends.length);
  for (const v of [bbox.minX, bbox.minY, bbox.maxX, bbox.maxY]) u16(Math.round(v) & 0xffff);
  for (const end of ends) u16(end);
  u16(0); // no instructions

  const flags: number[] = [];
  const xs: number[] = [];
  const ys: number[] = [];
  let lastX = 0;
  let lastY = 0;
  const delta = (d: number, shortBit: number, sameBit: number, into: number[]) => {
    if (d === 0) return sameBit;
    if (Math.abs(d) <= 255) {
      into.push(Math.abs(d));
      return shortBit | (d > 0 ? sameBit : 0);
    }
    into.push((d >> 8) & 255, d & 255);
    return 0;
  };
  for (const pt of points) {
    flags.push(
      (pt.onCurve ? 1 : 0) | delta(pt.x - lastX, 2, 16, xs) | delta(pt.y - lastY, 4, 32, ys),
    );
    lastX = pt.x;
    lastY = pt.y;
  }
  out.push(...flags, ...xs, ...ys);
  while (out.length % 4) out.push(0); // glyphs are 4-byte aligned
  return out;
}

/** Bytes in fontkit's own Buffer class, taken from a real encoded glyph (see `emptyGlyph`). */
function fontkitBuffer(
  font: FontkitFont,
  encoder: { encodeSimple(path: unknown, instructions: unknown[]): Uint8Array },
  bytes: number[],
): Uint8Array {
  const sample = emptyGlyph(font, encoder) as Uint8Array & { constructor: { from(b: number[]): Uint8Array } };
  return sample.constructor.from(bytes);
}

/** Makes the font's subsets re-encode every glyph from its outline (see the file comment). */
function reencodeSubsets(font: FontkitFont): void {
  const createSubset = font.createSubset.bind(font);
  font.createSubset = () => {
    const subset = createSubset();
    const encoder = subset.glyphEncoder;
    if (!encoder) return subset; // a CFF subset: not affected
    subset._addGlyph = function (this: FontkitSubset, gid: number) {
      const glyph = this.font.getGlyph(gid);
      // An empty glyph (a space) has no outline; fontkit itself never encodes one.
      const empty = !(glyph.path as { commands: unknown[] }).commands.length;
      const bytes = empty
        ? emptyGlyph(this.font, encoder)
        : fontkitBuffer(this.font, encoder, encodeOutline(glyph.path as PathLike));
      this.glyf.push(bytes);
      this.loca.offsets.push(this.offset);
      this.hmtx.metrics.push({
        advance: glyph.advanceWidth,
        bearing: glyph._getMetrics().leftBearing,
      });
      this.offset += bytes.length;
      return this.glyf.length - 1;
    };
    return subset;
  };
}

type StepContext = { prev: number; next: number | string; done: boolean; stop(): void };

/**
 * fontkit's shaper for Devanagari and other Indic, Khmer and Tibetan scripts was compiled from a
 * generator and expects a global `regeneratorRuntime`, which it does not ship: without one, that text
 * throws. This is the part of it that the shaper uses. It is a global only while fontkit shapes.
 */
const generatorRuntime = {
  mark: <T>(fn: T): T => fn,
  wrap(step: (context: StepContext) => unknown) {
    const context: StepContext = { prev: 0, next: 0, done: false, stop: () => void (context.done = true) };
    const iterator = {
      next() {
        const value = context.done ? undefined : step(context);
        return { value, done: context.done };
      },
      [Symbol.iterator]: () => iterator,
    };
    return iterator;
  },
};

function withGeneratorRuntime<T>(run: () => T): T {
  const scope = globalThis as { regeneratorRuntime?: unknown };
  if (scope.regeneratorRuntime) return run();
  scope.regeneratorRuntime = generatorRuntime;
  try {
    return run();
  } finally {
    delete scope.regeneratorRuntime;
  }
}

/** Scripts whose shaping needs it: the Indic blocks to Myanmar, Khmer, and the later Brahmic ones. */
const NEEDS_GENERATOR = /[\u0900-\u109F\u1700-\u18AF\u1900-\u1CFF\uA800-\uABFF]|[\u{11000}-\u{11FFF}]/u;

/** Words remembered per font, and the longest text worth remembering. */
const MAX_SHAPED = 1000;
const MAX_SHAPED_LENGTH = 64;

/**
 * Shaping (choosing and placing glyphs) is most of the work of writing a PDF, and pdf-lib asks for
 * it again each time a word is measured or written. The answer depends only on the font and the
 * text, so each word is shaped once.
 */
function rememberShaping(font: FontkitFont): void {
  const layout = font.layout.bind(font);
  const shape: typeof layout = (text, ...rest) =>
    NEEDS_GENERATOR.test(text) ? withGeneratorRuntime(() => layout(text, ...rest)) : layout(text, ...rest);
  const shaped = createLru<string, unknown>(MAX_SHAPED);
  font.layout = (text, ...rest) => {
    if (text.length > MAX_SHAPED_LENGTH || rest.some((r) => r !== undefined))
      return shape(text, ...rest);
    let run = shaped.get(text);
    if (!run) shaped.set(text, (run = shape(text)));
    return run;
  };
}

type Woff2Font = {
  _decompressed?: boolean;
  _dataPos: number;
  stream: {
    pos: number;
    readBuffer(length: number): Uint8Array & { constructor: { from(b: Uint8Array): Uint8Array } };
    constructor: new (buffer: unknown) => Woff2Font["stream"];
  };
  directory: {
    totalCompressedSize: number;
    tables: Record<string, { offset: number; length: number; transformLength?: number | null }>;
  };
};

const nativeWoff2Classes = new WeakSet<object>();

/** fontkit's `_decompress` for WOFF2, with the runtime's Brotli in place of the JavaScript one. */
function decompressNatively(font: FontkitFont, native: NativeFontTools): void {
  const proto = Object.getPrototypeOf(font) as { _decompress(this: Woff2Font): void };
  if (nativeWoff2Classes.has(proto)) return;
  nativeWoff2Classes.add(proto);
  proto._decompress = function () {
    if (this._decompressed) return;
    this.stream.pos = this._dataPos;
    const packed = this.stream.readBuffer(this.directory.totalCompressedSize);
    let size = 0;
    for (const table of Object.values(this.directory.tables)) {
      table.offset = size;
      size += table.transformLength ?? table.length;
    }
    const tables = native.brotli(packed, size);
    this.stream = new this.stream.constructor(packed.constructor.from(tables));
    this._decompressed = true;
  };
}

/**
 * Parsed fonts kept between documents. Each counts as its unpacked size plus an allowance for what
 * it remembers (glyphs, shaped words), so neither many fonts nor one huge one can fill the memory.
 */
const PARSED_BUDGET = 64 * 1024 * 1024;
const PARSED_OVERHEAD = 2 * 1024 * 1024;
const parsedFonts = new WeakMap<object, Lru<string, FontkitFont>>();

function unpackedSize(font: FontkitFont, fileSize: number): number {
  if (typeof font._decompress !== "function") return fileSize;
  const tables = Object.values(font.directory.tables) as { length: number; transformLength?: number | null }[];
  return tables.reduce((n, t) => n + (t.transformLength ?? t.length), fileSize);
}

/**
 * What a WOFF or WOFF2 file says its tables unpack to, from its table directory; 0 for other files,
 * which are not packed. Unpacking stops at the declared sizes, so this is the most memory it takes.
 */
export function declaredSize(b: Uint8Array): number {
  const kind = String.fromCharCode(...b.subarray(0, 4));
  if ((kind !== "wOFF" && kind !== "wOF2") || b.length < 48) return 0;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = view.getUint16(12);
  let total = 0;
  if (kind === "wOFF") {
    for (let i = 0, at = 44; i < count && at + 20 <= b.length; i++, at += 20) total += view.getUint32(at + 12);
    return total;
  }
  let at = 48;
  const base128 = (): number => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const byte = b[at++] ?? 0;
      v = v * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) break;
    }
    return v;
  };
  for (let i = 0; i < count && at < b.length; i++) {
    const flags = b[at++]!;
    const tag = flags & 0x3f;
    let custom = "";
    if (tag === 0x3f) {
      custom = String.fromCharCode(...b.subarray(at, at + 4));
      at += 4;
    }
    const length = base128();
    // glyf and loca are transformed unless their version is 3, other tables unless it is 0.
    const glyphs = tag === 10 || tag === 11 || custom === "glyf" || custom === "loca";
    const transformed = glyphs ? flags >> 6 !== 3 : flags >> 6 !== 0;
    total += Math.max(length, transformed ? base128() : 0);
  }
  return total;
}

/**
 * Wraps fontkit's `create` for pdf-lib's `registerFontkit`. With `native` (on a server), a font
 * file already parsed for an earlier document is reused. It is found by a hash of its content,
 * never by its name, so one client's file cannot stand in for another's.
 */
export function adaptFontkit<T extends FontkitLike>(fontkit: T, native?: NativeFontTools | null, maxUnpackedBytes = Infinity): T {
  let parsed: Lru<string, FontkitFont> | undefined;
  if (native) {
    parsed = parsedFonts.get(fontkit);
    if (!parsed) parsedFonts.set(fontkit, (parsed = createLru(PARSED_BUDGET)));
  }
  return {
    ...fontkit,
    create(bytes: Uint8Array, postscriptName?: string) {
      const settings = variations.get(bytes);
      // Checked for every document, as a remembered font may have been let in by a higher limit.
      const unpacked = declaredSize(bytes);
      if (unpacked > maxUnpackedBytes) {
        throw new LayoutError(`a font unpacks to ${unpacked} bytes, more than the limit of ${maxUnpackedBytes}; raise limits.maxUnpackedFontBytes`);
      }
      const key = native
        ? JSON.stringify([native.sha256(bytes), settings ?? null, postscriptName ?? null])
        : "";
      const known = parsed?.get(key);
      if (known) return known;
      let font = fontkit.create(bytes, postscriptName) as FontkitFont;
      // Taken before anything reads a table: reading a WOFF2 table replaces the stream.
      const original = font.stream.buffer;
      if (native && typeof font._decompress === "function") decompressNatively(font, native);
      const cost = PARSED_OVERHEAD + unpackedSize(font, bytes.length);
      if (settings && isVariableFont(font)) font = instance(font, original, settings);
      if (typeof font._decompress === "function" || font._variationProcessor) reencodeSubsets(font);
      if (typeof font.layout === "function") rememberShaping(font);
      parsed?.set(key, font, cost);
      return font;
    },
  };
}
