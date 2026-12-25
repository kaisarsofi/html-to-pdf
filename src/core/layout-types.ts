/**
 * layout-types.ts
 *
 * The paint primitives the layout extractor produces and the layout writer
 * draws. All geometry is in CSS px relative to the root's top-left corner.
 */

import type { Rgba } from "./color.js";
import type { Radii } from "./layout-math.js";
import type { PathSegment } from "./svg-path.js";
import type { AvoidBand } from "./page-breaker.js";
import type { RunStyle } from "./font-registry.js";
import type { StructTag } from "./tagging.js";

export type Rect = { x: number; y: number; w: number; h: number };

export type RectPrim = Rect & {
  type: "rect";
  radii: Radii | null;
  color: Rgba;
  alpha: number;
};

export type GradientPrim = Rect & {
  type: "gradient";
  radii: Radii | null;
  alpha: number;
  axis: { x0: number; y0: number; x1: number; y1: number };
  stops: { pos: number; color: Rgba }[];
};

/**
 * A gradient that only changes opacity (one colour), drawn as flat translucent vector bands so it
 * stays cheap to scroll in a PDF viewer. `shape` "linear" runs along `axis`; "radial" grows from the
 * centre of the box to its farthest corner. Band positions are 0..1 along that line.
 */
export type AlphaGradientPrim = Rect & {
  type: "alpha-gradient";
  radii: Radii | null;
  alpha: number;
  color: Rgba;
  shape: "linear" | "radial";
  axis: { x0: number; y0: number; x1: number; y1: number };
  bands: { from: number; to: number; alpha: number }[];
};

export type BorderSide = { w: number; kind: string; color: Rgba };

export type BorderPrim = Rect & {
  type: "border";
  radii: Radii | null;
  alpha: number;
  /** top, right, bottom, left */
  sides: BorderSide[];
};

export type ImagePrim = Rect & {
  type: "image";
  radii: Radii | null;
  alpha: number;
  /** a URL to fetch, or already-encoded PNG or JPEG bytes */
  src?: string;
  bytes?: Uint8Array;
  /** in a serialised layout: the key of the image's bytes in `resources.images` */
  ref?: string;
  naturalW?: number;
  naturalH?: number;
  fit: string;
  posX?: number;
  posY?: number;
  /** tell the viewer to smooth this image when scaling up (low-resolution gradients) */
  smooth?: boolean;
  /** index of its figure in `layout.tags` (an <img> with alt text) */
  tag?: number;
  /** a word's text-shadow, drawn as a picture */
  shadowOfText?: true;
  /** index in `layout.fields`, for a text-shadow of a field's words */
  field?: number;
};

export type TextInfo = RunStyle & {
  fontSizePt: number;
  color: Rgba;
  ascent: number;
  letterSpacingPt: number;
  transform: string;
  underline: boolean;
  /** text-decoration: line-through / overline (from the element or an ancestor) */
  strike?: boolean;
  overline?: boolean;
  /** the decoration's colour and thickness (CSS px), when not the text's own colour / automatic */
  decoColor?: Rgba;
  decoThickness?: number;
  /** text-decoration-style, when not solid */
  decoStyle?: "double" | "dotted" | "dashed" | "wavy";
  /** -webkit-text-stroke: width in CSS px and colour; with a transparent fill, only the outline */
  stroke?: { w: number; color: Rgba };
  /** font-variant: small-caps ("lower": lowercase letters as small capitals) or all-small-caps ("all") */
  smallCaps?: "lower" | "all";
  visible: boolean;
};

export type TextPrim = Rect & {
  type: "text";
  text: string;
  baseline: number;
  style: TextInfo;
  alpha: number;
  /**
   * The word drawn by the browser (PNG), for when no font the PDF has can draw all of it
   * (emoji, or a script whose font is the computer's own). In a serialised layout: `rasterRef`,
   * a key of `images`.
   */
  raster?: Uint8Array;
  rasterRef?: string;
  /** index of the element this word belongs to in `layout.tags` */
  tag?: number;
  /** index in `layout.fields` of the `data-pdf-field` element this word is in */
  field?: number;
  /** Set by the server for a field's value: drawn at its natural width, aligned in the box. */
  place?: FieldAlign;
};

export type FieldAlign = "left" | "center" | "right";

/** A `data-pdf-field` name: letters, digits, `_`, `-` and `.`, as in `invoice.total`. */
export const FIELD_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

/**
 * An element marked `data-pdf-field="name"`: a value the server writes itself (a total, a name),
 * so what the browser sent for it is never what the PDF shows. The content box, in CSS px.
 */
export type FieldBox = Rect & { name: string; align: FieldAlign };

/** [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f (the SVG / PDF convention). */
export type Matrix = [number, number, number, number, number, number];

export type VectorShape = {
  segments: PathSegment[];
  /** shape -> SVG user space */
  matrix: Matrix;
  fill: Rgba | null;
  stroke: Rgba | null;
  strokeWidth: number;
  cap: "butt" | "round" | "square";
  join: "miter" | "round" | "bevel";
  evenOdd: boolean;
  dash: number[] | null;
  /** combined opacity of this shape (element opacity x fill/stroke opacity) */
  opacity: number;
};

/** An inline <svg> drawn as real vector paths instead of a picture. */
export type VectorPrim = Rect & {
  type: "vector";
  alpha: number;
  /** SVG user space -> CSS px relative to the root: px = sx*x + tx, py = sy*y + ty */
  userToPx: { sx: number; sy: number; tx: number; ty: number };
  shapes: VectorShape[];
};

/**
 * An outer box-shadow, drawn as a few stacked translucent shapes that fake the blur (cheap for a
 * viewer to scroll, unlike a bitmap). `x/y/w/h` is the element's own box, which is cut out of the
 * shadow so it never shows through a translucent background.
 */
export type ShadowPrim = Rect & {
  type: "shadow";
  /** the element's corner radii */
  radii: Radii | null;
  dx: number;
  dy: number;
  /** spread plus the layer's growth beyond the box, in px (negative shrinks) */
  layers: {
    grow: number;
    alpha: number;
    /** the layer's own corner radius in px, instead of the element's grown by `grow` */
    round?: number;
  }[];
  color: Rgba;
  alpha: number;
  /**
   * True when the element can be see-through, so its own box must be cut out of the shadow (a clip).
   * An opaque element hides whatever is under it, so each layer is just a ring around the box, which
   * is far cheaper for a viewer to draw than a full-size translucent fill.
   */
  cutout: boolean;
};

/**
 * A clickable area. `href` is an external URL (http, https, mailto, tel); a link to an element of the
 * document itself has `dest`, the id of that element in `Layout.anchors`, and jumps to its page.
 */
export type LinkPrim = Rect & {
  type: "link";
  href: string;
  dest?: string;
  alpha: number;
};
export type ClipStartPrim = Rect & { type: "clip-start"; radii: Radii | null };
export type ClipEndPrim = { type: "clip-end" };

/**
 * Starts a CSS `transform`. `matrix` maps points of the untransformed layout (CSS px, relative to the
 * root, y down) to where the element really ends up, with the transform-origin already folded in.
 * Everything up to the matching `transform-end` is drawn through it.
 */
export type TransformStartPrim = Rect & {
  type: "transform-start";
  matrix: Matrix;
};
export type TransformEndPrim = { type: "transform-end" };

/** Starts a CSS `clip-path`: everything up to the matching `shape-clip-end` is clipped to this path (CSS px). */
export type ShapeClipStartPrim = Rect & {
  type: "shape-clip-start";
  segments: PathSegment[];
  evenOdd: boolean;
};
export type ShapeClipEndPrim = { type: "shape-clip-end" };

export type Prim =
  | AlphaGradientPrim
  | ShadowPrim
  | VectorPrim
  | RectPrim
  | GradientPrim
  | BorderPrim
  | ImagePrim
  | TextPrim
  | LinkPrim
  | ClipStartPrim
  | ClipEndPrim
  | TransformStartPrim
  | TransformEndPrim
  | ShapeClipStartPrim
  | ShapeClipEndPrim;

/** Prims that only open or close a scope; they draw nothing themselves. */
export const isScopePrim = (
  p: Prim,
): p is ClipEndPrim | TransformEndPrim | ShapeClipEndPrim =>
  p.type === "clip-end" ||
  p.type === "transform-end" ||
  p.type === "shape-clip-end";

/**
 * A table whose header row(s) can be repeated at the top of every page the table continues on.
 * `top`/`bottom` are the table's edges, `headTop`/`headBottom` its `<thead>`'s.
 */
export type RepeatBand = {
  top: number;
  bottom: number;
  headTop: number;
  headBottom: number;
};

/** A heading, for the PDF's bookmark outline. `level` is 1 for `<h1>` ... 6 for `<h6>`. */
export type Heading = { level: number; text: string; y: number };

export type Layout = {
  prims: Prim[];
  avoid: AvoidBand[];
  width: number;
  height: number;
  /** Effects the page uses that are not drawn (inset shadows, filters...). Informational, not errors. */
  notes: string[];
  /**
   * The lines of each paragraph of two or more lines, flattened: [top0, bottom0, top1, bottom1, ...].
   * Used to keep widows and orphans (lone first or last lines) off page edges.
   */
  paragraphs?: number[][];
  /** Positions where a new page must start (`break-before: page`, `break-after: page`). */
  breaks?: number[];
  /** Tables whose header repeats on each page they continue on. */
  repeats?: RepeatBand[];
  /** Ids that links inside the document point to, and where each element starts. */
  anchors?: Record<string, number>;
  /** Headings in document order, for the outline. */
  headings?: Heading[];
  /** Elements marked `data-pdf-field`; their words point here with `field`. */
  fields?: FieldBox[];
  /** Structure elements for a tagged PDF; words and images point here with `tag`. */
  tags?: StructTag[];
};
