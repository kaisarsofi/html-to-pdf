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

type Settings = Record<string, number>;

type FontkitGlyph = {
  path: unknown;
  advanceWidth: number;
  _getMetrics(): { leftBearing: number };
};

type FontkitFont = {
  constructor: new (stream: unknown, coords: number[] | null) => FontkitFont;
  stream: { buffer: unknown; constructor: new (buffer: unknown) => { pos: number } };
  directory: { tables: Record<string, unknown> };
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
      const bytes = empty ? emptyGlyph(this.font, encoder) : encoder.encodeSimple(glyph.path, []);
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

/** Wraps fontkit's `create` for pdf-lib's `registerFontkit`. */
export function adaptFontkit<T extends FontkitLike>(fontkit: T): T {
  return {
    ...fontkit,
    create(bytes: Uint8Array, postscriptName?: string) {
      let font = fontkit.create(bytes, postscriptName) as FontkitFont;
      // Taken before anything reads a table: reading a WOFF2 table replaces the stream.
      const original = font.stream.buffer;
      const settings = variations.get(bytes);
      if (settings && isVariableFont(font)) font = instance(font, original, settings);
      if (typeof font._decompress === "function" || font._variationProcessor) reencodeSubsets(font);
      return font;
    },
  };
}
