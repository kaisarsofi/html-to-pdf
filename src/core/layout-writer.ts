/**
 * layout-writer.ts
 *
 * Draws the primitives from layout-extractor.ts onto PDF pages at their real
 * positions. Each page is one vertical slice of the document: everything is
 * shifted up by the slice's start and clipped to the page, so a card or a
 * gradient that straddles a cut simply continues on the next page.
 *
 * Everything is vector except images: text stays text, fills and borders are
 * paths, opaque gradients are PDF axial shadings (resolution independent), and
 * links are real clickable annotations.
 */

import {
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFOperator,
  PDFString,
  LineCapStyle,
  LineJoinStyle,
  appendBezierCurve,
  clip,
  concatTransformationMatrix,
  closePath,
  endPath,
  fill,
  fillAndStroke,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setDashPattern,
  setLineCap,
  setLineJoin,
  setFillingColor,
  setGraphicsState,
  setLineWidth,
  setStrokingColor,
  stroke,
  type PDFImage,
  type PDFOperator as Operator,
  type PDFPage,
  type PDFRef,
} from "pdf-lib";
import type { Rgba } from "./color.js";
import type { ResolvedWatermark } from "../config.js";
import type { FontSetup } from "../fonts/runtime.js";
import { createRegistry } from "../fonts/runtime.js";
import {
  createImageEmbedder,
  IMAGE_DEFAULTS,
  sniffImageKind,
  type ImageLoader,
  type ImageResolution,
} from "./image-embed.js";
import { safePng } from "./safe-png.js";
import {
  fitImage,
  hasRadius,
  growRadii,
  insetRadii,
  invertMatrix,
  multiplyMatrix,
  type Matrix2D,
  type Radii,
} from "./layout-math.js";
import type { Layout, Prim, RepeatBand, TextPrim } from "./layout-types.js";
import { drawRunText } from "./text-draw.js";
import { createHiddenText } from "./hidden-text.js";
import { nativeDeflate, useDeflate, useDeflateForStreams } from "./deflate.js";
import { artifactEnd, artifactStart, createTagger } from "./tagging.js";
import { encryptDocument, type EncryptOptions } from "./encrypt.js";

const PX_TO_PT = 72 / 96;
const KAPPA = 0.5522847498;

export type LayoutWriteOptions = FontSetup & {
  pageWidthPt: number;
  pageHeightPt: number;
  marginTopPt: number;
  marginBottomPt: number;
  marginLeftPt: number;
  /** page boundaries in CSS px; page i covers [cuts[i], cuts[i+1]) */
  cuts: number[];
  /** PDF points per CSS px */
  scale: number;
  imageLoader?: ImageLoader;
  /** false embeds every image exactly as fetched */
  imageResolution?: Partial<ImageResolution> | false;
  pageBackground?: { r: number; g: number; b: number } | null;
  /** per page (parallel to `cuts`): the index of the `layout.repeats` entry drawn at its top */
  pageRepeats?: (number | null)[];
  header?: PageDecoration | null;
  footer?: PageDecoration | null;
  watermark?: ResolvedWatermark | null;
  /** Password-protect the PDF (AES-256). */
  encrypt?: EncryptOptions | null;
  /** Write a tagged (accessible) PDF: structure tree from `layout.tags`, decoration as artifacts. */
  tagged?: boolean;
  /** value of the `{title}` token */
  title?: string;
  /** value of the `{date}` token */
  date?: string;
  /** headings down to this level go in the bookmark outline; 0 or undefined for none */
  outlineLevels?: number;
  metadata?: PdfMetadata;
  /**
   * false: never fetch an image `src` or font `url` (on a server, a layout from a client must not
   * make it request arbitrary addresses). Default true.
   */
  fetch?: boolean;
};

/** Operators for a rounded rectangle; x, yBottom, w, h and radii in PDF points. */
function pathOps(
  x: number,
  yb: number,
  w: number,
  h: number,
  r: Radii | null,
): Operator[] {
  const top = yb + h;
  if (!r || !hasRadius(r)) {
    return [
      moveTo(x, yb),
      lineTo(x + w, yb),
      lineTo(x + w, top),
      lineTo(x, top),
      closePath(),
    ];
  }
  const { tl, tr, br, bl } = r;
  return [
    moveTo(x + tl.x, top),
    lineTo(x + w - tr.x, top),
    appendBezierCurve(
      x + w - tr.x + tr.x * KAPPA,
      top,
      x + w,
      top - tr.y + tr.y * KAPPA,
      x + w,
      top - tr.y,
    ),
    lineTo(x + w, yb + br.y),
    appendBezierCurve(
      x + w,
      yb + br.y - br.y * KAPPA,
      x + w - br.x + br.x * KAPPA,
      yb,
      x + w - br.x,
      yb,
    ),
    lineTo(x + bl.x, yb),
    appendBezierCurve(
      x + bl.x - bl.x * KAPPA,
      yb,
      x,
      yb + bl.y - bl.y * KAPPA,
      x,
      yb + bl.y,
    ),
    lineTo(x, top - tl.y),
    appendBezierCurve(
      x,
      top - tl.y + tl.y * KAPPA,
      x + tl.x - tl.x * KAPPA,
      top,
      x + tl.x,
      top,
    ),
    closePath(),
  ];
}

const ZERO_RADII: Radii = {
  tl: { x: 0, y: 0 },
  tr: { x: 0, y: 0 },
  br: { x: 0, y: 0 },
  bl: { x: 0, y: 0 },
};

const scaleRadii = (r: Radii | null, k: number): Radii | null =>
  r && {
    tl: { x: r.tl.x * k, y: r.tl.y * k },
    tr: { x: r.tr.x * k, y: r.tr.y * k },
    br: { x: r.br.x * k, y: r.br.y * k },
    bl: { x: r.bl.x * k, y: r.bl.y * k },
  };

/** pdf-lib exports no typed names for the even-odd fill ('f*') and shading ('sh') operators. */
const rawOp = (
  name: string,
  args?: Parameters<typeof PDFOperator.of>[1],
): Operator => PDFOperator.of(name as never, args);

const sameColor = (a: Rgba, b: Rgba) =>
  a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;

export async function writeLayoutPdf(
  layout: Layout,
  options: LayoutWriteOptions,
): Promise<{ bytes: Uint8Array; warnings: string[]; pageCount: number }> {
  const k = options.scale;
  const fs = k / PX_TO_PT; // converts the extractor's pt font sizes to the fitted scale
  const pdfDoc = await PDFDocument.create();
  const deflate = await nativeDeflate();
  if (deflate) useDeflateForStreams(pdfDoc, deflate);

  const fonts = createRegistry(pdfDoc, options);

  /**
   * A field's value from the server: at its natural width, aligned in the field's box as the
   * element's text was, and made smaller (to 60% at most) when it would not fit.
   */
  const placeField = (p: TextPrim): TextPrim => {
    const size = p.style.fontSizePt * fs;
    let width: number;
    try {
      width = fonts.resolve(p.style).widthOfTextAtSize(p.text, size);
    } catch {
      width = p.text.length * size * 0.5;
    }
    width = (width + p.style.letterSpacingPt * fs * [...p.text].length) / k;
    let style = p.style;
    if (p.w > 0 && width > p.w) {
      const ratio = Math.max(0.6, p.w / width);
      style = { ...style, fontSizePt: style.fontSizePt * ratio, letterSpacingPt: style.letterSpacingPt * ratio };
      width *= ratio;
    }
    const x = p.place === "right" ? p.x + p.w - width : p.place === "center" ? p.x + (p.w - width) / 2 : p.x;
    return { ...p, style, x, w: width };
  };
  const placed = (p: Prim): Prim => (p.type === "text" && p.place ? placeField(p) : p);
  const textPrims = layout.prims.filter(
    (p): p is Extract<Prim, { type: "text" }> => p.type === "text",
  );
  const decorationRuns = [options.header, options.footer]
    .filter((d): d is PageDecoration => !!d)
    .flatMap((d) =>
      [d.left, d.center, d.right]
        .filter((t): t is string => !!t)
        .map((t) => ({
          run: {
            fontFamily: d.fontFamily,
            fontWeight: 400,
            bold: false,
            italic: false,
          },
          text: fillTemplate(t, {
            page: "0123456789",
            pages: "0123456789",
            title: options.title ?? "",
            date: options.date ?? "",
          }),
        })),
    );
  const wm = options.watermark;
  const watermarkRun = wm
    ? { fontFamily: wm.fontFamily, fontWeight: 700, bold: true, italic: false }
    : null;
  await fonts.prepareText([
    ...textPrims.map((p) => ({ run: p.style, text: p.text })),
    ...decorationRuns,
    ...(wm && watermarkRun
      ? [{ run: watermarkRun, text: fillTemplate(wm.text, { page: "0123456789", pages: "0123456789", title: options.title ?? "", date: options.date ?? "" }) }]
      : []),
  ]);

  const warnings = fonts.warnings;
  const hiddenText = createHiddenText(pdfDoc);
  const tagger = options.tagged ? createTagger(pdfDoc, layout.tags ?? []) : null;
  const imageCfg: ImageResolution | null =
    options.imageResolution === false
      ? null
      : { ...IMAGE_DEFAULTS, ...(options.imageResolution ?? {}) };
  const images = createImageEmbedder(pdfDoc, {
    ...(options.imageLoader ? { loader: options.imageLoader } : {}),
    config: imageCfg,
    warnings,
  });

  // Image bytes already in hand (a serialised layout's resources, a rasterised SVG): embedded once
  // per distinct array, as PNG or JPEG by their signature.
  const byteImages = new WeakMap<Uint8Array, Promise<PDFImage | null>>();
  const embedBytes = (bytes: Uint8Array): Promise<PDFImage | null> => {
    let hit = byteImages.get(bytes);
    if (!hit) {
      const kind = sniffImageKind(bytes);
      hit = (
        kind === "jpg"
          ? pdfDoc.embedJpg(bytes)
          : kind === "png"
            ? safePng(bytes).then((png) => pdfDoc.embedPng(png))
            : Promise.reject(new Error("unsupported image format"))
      ).catch((err: unknown) => {
        warnings.push(
          `html-to-pdf: could not embed an image: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      });
      byteImages.set(bytes, hit);
    }
    return hit;
  };

  const alphaRefs = new Map<string, PDFRef>();
  let shadingCounter = 0;

  const alphaName = (page: PDFPage, alpha: number): string => {
    const key = alpha.toFixed(3);
    if (!alphaRefs.has(key)) {
      alphaRefs.set(
        key,
        pdfDoc.context.register(
          pdfDoc.context.obj({ Type: "ExtGState", ca: alpha, CA: alpha }),
        ),
      );
    }
    const name = `GSa${key.replace(".", "_")}`;
    page.node.setExtGState(PDFName.of(name), alphaRefs.get(key)!);
    return name;
  };
  const withAlpha = (page: PDFPage, alpha: number): Operator[] =>
    alpha < 0.999
      ? [setGraphicsState(alphaName(page, Math.max(0, alpha)))]
      : [];

  function registerShading(page: PDFPage, dict: PDFDict): string {
    const ref = pdfDoc.context.register(dict);
    const resources = page.node.normalizedEntries().Resources;
    let shadings = resources.lookupMaybe(PDFName.of("Shading"), PDFDict);
    if (!shadings) {
      shadings = pdfDoc.context.obj({});
      resources.set(PDFName.of("Shading"), shadings);
    }
    const name = `Sh${++shadingCounter}`;
    shadings.set(PDFName.of(name), ref);
    return name;
  }

  function stitchedFunction(rawStops: { pos: number; color: Rgba }[]): PDFRef {
    // The shading function is defined on [0,1]. Clamp stops into it and pad with
    // flat colour at either end so a gradient that starts at 20% still holds its
    // first colour from 0 to 20%.
    const stops = rawStops.map((s) => ({
      pos: Math.min(1, Math.max(0, s.pos)),
      color: s.color,
    }));
    if (stops[0]!.pos > 0) stops.unshift({ pos: 0, color: stops[0]!.color });
    if (stops[stops.length - 1]!.pos < 1)
      stops.push({ pos: 1, color: stops[stops.length - 1]!.color });

    const color = (c: Rgba) => [c.r, c.g, c.b];
    const segments: PDFRef[] = [];
    for (let i = 0; i < stops.length - 1; i++) {
      segments.push(
        pdfDoc.context.register(
          pdfDoc.context.obj({
            FunctionType: 2,
            Domain: [0, 1],
            C0: color(stops[i]!.color),
            C1: color(stops[i + 1]!.color),
            N: 1,
          }),
        ),
      );
    }
    if (segments.length === 1) return segments[0]!;

    // PDF requires strictly increasing bounds, so a hard colour stop (two stops
    // at one position) is nudged apart by a hair.
    const bounds: number[] = [];
    let prev = 0;
    for (const s of stops.slice(1, -1)) {
      prev = Math.min(1 - 1e-6, Math.max(s.pos, prev + 1e-6));
      bounds.push(prev);
    }
    return pdfDoc.context.register(
      pdfDoc.context.obj({
        FunctionType: 3,
        Domain: [0, 1],
        Functions: segments,
        Bounds: bounds,
        Encode: segments.flatMap(() => [0, 1]),
      }),
    );
  }

  // How wide each image needs to be: its largest drawn size times pixelRatio.
  const requiredWidth = new Map<string, number>();
  if (imageCfg) {
    for (const p of layout.prims) {
      if (p.type !== "image" || !p.src) continue;
      const drawn = fitImage(
        p.naturalW,
        p.naturalH,
        p.w,
        p.h,
        p.fit,
        p.posX ?? 0.5,
        p.posY ?? 0.5,
      );
      requiredWidth.set(
        p.src,
        Math.max(requiredWidth.get(p.src) ?? 0, drawn.w * imageCfg.pixelRatio),
      );
    }
  }

  const pageContentHeightPt =
    options.pageHeightPt - options.marginTopPt - options.marginBottomPt;
  const contentWidthPt = options.pageWidthPt - options.marginLeftPt * 2;
  const contentTopPt = options.pageHeightPt - options.marginTopPt;

  // The pages: each is a slice [top, bottom) of the document, optionally with a repeated table
  // header drawn above it.
  const slices: { top: number; bottom: number; repeat: RepeatBand | null }[] =
    [];
  for (let i = 0; i < options.cuts.length - 1; i++) {
    const top = options.cuts[i]!;
    const bottom = options.cuts[i + 1]!;
    if (bottom - top < 0.5 && i > 0) continue;
    const r = options.pageRepeats?.[i];
    const repeat =
      r !== null && r !== undefined ? (layout.repeats?.[r] ?? null) : null;
    slices.push({ top, bottom, repeat });
  }

  const pageRefs: PDFRef[] = [];
  const internalLinks: {
    page: PDFPage;
    rect: [number, number, number, number];
    dest: string;
  }[] = [];

  /**
   * Draws the document between `top` and `bottom` (CSS px) onto `page`, with `top` landing at
   * `originTopPt` (PDF points from the page bottom), clipped to the rectangle `clip`.
   */
  /** Opens or closes a clip or transform: always replayed, so the graphics state stays balanced. */
  const isScope = (p: Prim) => p.type.endsWith("-start") || p.type.endsWith("-end");
  // Where each primitive really lands (through any transforms), computed once for all pages.
  const prims = layout.prims;
  const extTop = new Float64Array(prims.length);
  const extBottom = new Float64Array(prims.length);
  {
    const stack: Matrix2D[] = [];
    for (let i = 0; i < prims.length; i++) {
      const p = prims[i]!;
      if (p.type === "transform-start") {
        stack.push(stack.length ? multiplyMatrix(stack[stack.length - 1]!, p.matrix) : p.matrix);
        continue;
      }
      if (p.type === "transform-end") {
        stack.pop();
        continue;
      }
      if (isScope(p)) continue;
      const q = p as Prim & { x: number; y: number; w: number; h: number };
      const m = stack[stack.length - 1];
      if (!m) {
        extTop[i] = q.y;
        extBottom[i] = q.y + q.h;
        continue;
      }
      const y1 = m[1] * q.x + m[3] * q.y + m[5];
      const y2 = m[1] * (q.x + q.w) + m[3] * q.y + m[5];
      const y3 = m[1] * q.x + m[3] * (q.y + q.h) + m[5];
      const y4 = m[1] * (q.x + q.w) + m[3] * (q.y + q.h) + m[5];
      extTop[i] = Math.min(y1, y2, y3, y4);
      extBottom[i] = Math.max(y1, y2, y3, y4);
    }
  }

  async function drawRegion(
    page: PDFPage,
    top: number,
    bottom: number,
    originTopPt: number,
    clipRect: { yb: number; h: number },
    withLinks: boolean,
  ): Promise<void> {
    const X = (px: number) => options.marginLeftPt + px * k;
    const Y = (py: number) => originTopPt - (py - top) * k;
    const box = (p: { x: number; y: number; w: number; h: number }) => ({
      x: X(p.x),
      yb: Y(p.y + p.h),
      w: p.w * k,
      h: p.h * k,
    });

    // Everything in the region is clipped to it.
    page.pushOperators(
      pushGraphicsState(),
      ...pathOps(
        options.marginLeftPt,
        clipRect.yb,
        contentWidthPt,
        clipRect.h,
        null,
      ),
      clip(),
      endPath(),
    );

    const fillOps = (
      ops: Operator[],
      color: Rgba,
      alpha: number,
      evenOdd = false,
    ) =>
      page.pushOperators(
        pushGraphicsState(),
        ...withAlpha(page, alpha * color.a),
        setFillingColor(rgb(color.r, color.g, color.b)),
        ...ops,
        evenOdd ? rawOp("f*") : fill(),
        popGraphicsState(),
      );

    // CSS px (y down, relative to the root) -> this page's PDF points, as a matrix.
    const toPage: Matrix2D = [
      k,
      0,
      0,
      -k,
      options.marginLeftPt,
      originTopPt + top * k,
    ];
    const fromPage = invertMatrix(toPage);
    // Content inside a transform lands away from where its untransformed box sits, so whether it
    // is on this page is decided from where the transforms (outermost first) really put it.
    const transforms: Matrix2D[] = [];

    for (let index = 0; index < prims.length; index++) {
      const p = placed(prims[index]!);
      // Not a scope, and not on this page: skipped before anything else (the common case on a
      // long document, so nothing is allocated for it).
      if (!isScope(p) && (extBottom[index]! <= top + 0.01 || extTop[index]! >= bottom - 0.01)) continue;
      if (
        p.type === "clip-end" ||
        p.type === "transform-end" ||
        p.type === "shape-clip-end"
      ) {
        if (p.type === "transform-end") transforms.pop();
        page.pushOperators(popGraphicsState());
        continue;
      }
      if (p.type === "transform-start") {
        transforms.push(
          transforms.length
            ? multiplyMatrix(transforms[transforms.length - 1]!, p.matrix)
            : p.matrix,
        );
        // The same move in page space: toPage * matrix * toPage^-1.
        const m = fromPage
          ? multiplyMatrix(multiplyMatrix(toPage, p.matrix), fromPage)
          : ([1, 0, 0, 1, 0, 0] as Matrix2D);
        page.pushOperators(
          pushGraphicsState(),
          concatTransformationMatrix(...m),
        );
        continue;
      }
      if (p.type === "shape-clip-start") {
        const ops: Operator[] = [pushGraphicsState()];
        for (const seg of p.segments) {
          if (seg.op === "M") ops.push(moveTo(X(seg.x), Y(seg.y)));
          else if (seg.op === "L") ops.push(lineTo(X(seg.x), Y(seg.y)));
          else if (seg.op === "C")
            ops.push(
              appendBezierCurve(
                X(seg.x1),
                Y(seg.y1),
                X(seg.x2),
                Y(seg.y2),
                X(seg.x),
                Y(seg.y),
              ),
            );
          else ops.push(closePath());
        }
        ops.push(p.evenOdd ? rawOp("W*") : clip(), endPath());
        page.pushOperators(...ops);
        continue;
      }
      if (p.type === "clip-start") {
        const b = box(p);
        page.pushOperators(
          pushGraphicsState(),
          ...pathOps(b.x, b.yb, b.w, b.h, scaleRadii(p.radii, k)),
          clip(),
          endPath(),
        );
        continue;
      }
      // Strictly outside the region: a line that starts exactly at the cut belongs to the next
      // page only. (Drawing it here too, clipped away, would leave invisible duplicate text that
      // copy, search and screen readers still find.)
      if (p.type === "link" && !withLinks) continue;
      // Tagged PDF: words and images belong to their element; everything else is an artifact.
      // (A repeated table header is drawn again on later pages: an artifact there too.)
      const tagged = !!tagger && p.type !== "link";
      if (tagged) {
        const tag = (p as { tag?: number }).tag;
        if (withLinks && (p.type === "text" || p.type === "image") && tag !== undefined) tagger!.begin(page, tag);
        else page.pushOperators(artifactStart());
      }
      try {
      const b = box(p);

      if (p.type === "shadow") {
        const hole = box(p);
        const holePath = pathOps(
          hole.x,
          hole.yb,
          hole.w,
          hole.h,
          scaleRadii(p.radii, k),
        );
        const ops: Operator[] = [
          pushGraphicsState(),
          setFillingColor(rgb(p.color.r, p.color.g, p.color.b)),
        ];
        if (p.cutout) {
          // See-through element: clip to everything EXCEPT its own box, then stack the layers.
          ops.push(
            ...pathOps(
              -1000,
              -1000,
              options.pageWidthPt + 2000,
              options.pageHeightPt + 2000,
              null,
            ),
            ...holePath,
            rawOp("W*"),
            endPath(),
          );
        }
        for (const layer of p.layers) {
          const g = layer.grow;
          const shape = box({
            x: p.x + p.dx - g,
            y: p.y + p.dy - g,
            w: p.w + g * 2,
            h: p.h + g * 2,
          });
          if (shape.w <= 0 || shape.h <= 0) continue;
          const corner = layer.round === undefined ? null : Math.min(layer.round, p.w / 2 + g, p.h / 2 + g);
          const radii =
            corner === null
              ? growRadii(p.radii ?? ZERO_RADII, g)
              : { tl: { x: corner, y: corner }, tr: { x: corner, y: corner }, br: { x: corner, y: corner }, bl: { x: corner, y: corner } };
          ops.push(
            pushGraphicsState(),
            ...withAlpha(page, p.alpha * layer.alpha),
            ...pathOps(
              shape.x,
              shape.yb,
              shape.w,
              shape.h,
              scaleRadii(radii, k),
            ),
            // An opaque element covers its own box, so the layer is only a ring around it.
            ...(p.cutout ? [] : holePath),
            p.cutout ? fill() : rawOp("f*"),
            popGraphicsState(),
          );
        }
        ops.push(popGraphicsState());
        page.pushOperators(...ops);
      } else if (p.type === "rect") {
        fillOps(
          pathOps(b.x, b.yb, b.w, b.h, scaleRadii(p.radii, k)),
          p.color,
          p.alpha,
        );
      } else if (p.type === "alpha-gradient") {
        const ops: Operator[] = [
          pushGraphicsState(),
          ...pathOps(b.x, b.yb, b.w, b.h, scaleRadii(p.radii, k)),
          clip(),
          endPath(),
          setFillingColor(rgb(p.color.r, p.color.g, p.color.b)),
        ];
        const pt = (x: number, y: number): [number, number] => [X(x), Y(y)];
        const polygon = (pts: [number, number][]): Operator[] => [
          moveTo(...pts[0]!),
          ...pts.slice(1).map((q) => lineTo(...q)),
          closePath(),
        ];
        if (p.shape === "linear") {
          const { x0, y0, x1, y1 } = p.axis;
          const len = Math.hypot(x1 - x0, y1 - y0) || 1;
          const ux = (x1 - x0) / len;
          const uy = (y1 - y0) / len;
          const vx = -uy;
          const vy = ux;
          const reach = Math.hypot(p.w, p.h);
          for (const band of p.bands) {
            const s0 = band.from * len;
            const s1 = band.to * len;
            const a = [x0 + ux * s0, y0 + uy * s0];
            const c = [x0 + ux * s1, y0 + uy * s1];
            ops.push(
              pushGraphicsState(),
              ...withAlpha(page, p.alpha * band.alpha),
              ...polygon([
                pt(a[0]! - vx * reach, a[1]! - vy * reach),
                pt(a[0]! + vx * reach, a[1]! + vy * reach),
                pt(c[0]! + vx * reach, c[1]! + vy * reach),
                pt(c[0]! - vx * reach, c[1]! - vy * reach),
              ]),
              fill(),
              popGraphicsState(),
            );
          }
        } else {
          const cx = p.x + p.w / 2;
          const cy = p.y + p.h / 2;
          const reach = Math.hypot(p.w / 2, p.h / 2);
          const circle = (r: number): Operator[] => {
            const kx = r * KAPPA;
            const [px, py] = pt(cx, cy);
            const R = r * k;
            const K = kx * k;
            return [
              moveTo(px + R, py),
              appendBezierCurve(px + R, py + K, px + K, py + R, px, py + R),
              appendBezierCurve(px - K, py + R, px - R, py + K, px - R, py),
              appendBezierCurve(px - R, py - K, px - K, py - R, px, py - R),
              appendBezierCurve(px + K, py - R, px + R, py - K, px + R, py),
              closePath(),
            ];
          };
          for (const band of p.bands) {
            ops.push(
              pushGraphicsState(),
              ...withAlpha(page, p.alpha * band.alpha),
              ...circle(band.to * reach),
              ...(band.from > 0.0005 ? circle(band.from * reach) : []),
              band.from > 0.0005 ? rawOp("f*") : fill(),
              popGraphicsState(),
            );
          }
        }
        ops.push(popGraphicsState());
        page.pushOperators(...ops);
      } else if (p.type === "gradient") {
        const dict = pdfDoc.context.obj({
          ShadingType: 2,
          ColorSpace: "DeviceRGB",
          Coords: [X(p.axis.x0), Y(p.axis.y0), X(p.axis.x1), Y(p.axis.y1)],
          Function: stitchedFunction(p.stops),
          Extend: [true, true],
        });
        const name = registerShading(page, dict);
        page.pushOperators(
          pushGraphicsState(),
          ...withAlpha(page, p.alpha),
          ...pathOps(b.x, b.yb, b.w, b.h, scaleRadii(p.radii, k)),
          clip(),
          endPath(),
          rawOp("sh", [PDFName.of(name)]),
          popGraphicsState(),
        );
      } else if (p.type === "border") {
        const [t, r, bo, l] = p.sides.map((s) => s.w * k) as [
          number,
          number,
          number,
          number,
        ];
        const colors = p.sides.filter((s) => s.w > 0).map((s) => s.color);
        const uniformColor = colors.every((c) => sameColor(c, colors[0]!));
        const radii = scaleRadii(p.radii, k);

        const isDashed = (kind: string) => kind === "dashed" || kind === "dotted";
        const alike = p.sides.every((s) => s.w === p.sides[0]!.w && s.kind === p.sides[0]!.kind);
        if (!hasRadius(p.radii) && !(alike && uniformColor) && p.sides.some((s) => s.w > 0 && isDashed(s.kind))) {
          // Some sides only, or unlike each other: a line for each.
          const [x0, y0, x1, y1] = [b.x, b.yb, b.x + b.w, b.yb + b.h];
          const lines = [
            [x0, y1 - t / 2, x1, y1 - t / 2],
            [x1 - r / 2, y1, x1 - r / 2, y0],
            [x0, y0 + bo / 2, x1, y0 + bo / 2],
            [x0 + l / 2, y1, x0 + l / 2, y0],
          ] as const;
          p.sides.forEach((s, i) => {
            const w = s.w * k;
            if (w <= 0 || s.color.a <= 0) return;
            const [ax, ay, bx, by] = lines[i]!;
            page.pushOperators(
              pushGraphicsState(),
              ...withAlpha(page, p.alpha * s.color.a),
              setStrokingColor(rgb(s.color.r, s.color.g, s.color.b)),
              setLineWidth(w),
              ...(isDashed(s.kind) ? [setDashPattern(s.kind === "dotted" ? [w, w] : [w * 3, w * 2], 0)] : []),
              moveTo(ax, ay),
              lineTo(bx, by),
              stroke(),
              popGraphicsState(),
            );
          });
        } else if (uniformColor) {
          const first = p.sides[0]!;
          const dashed =
            p.sides.every((s) => s.w === first.w) &&
            ["dashed", "dotted"].includes(first.kind);
          if (dashed) {
            const w = first.w * k;
            const c = colors[0]!;
            const half = w / 2;
            page.pushOperators(
              pushGraphicsState(),
              ...withAlpha(page, p.alpha * c.a),
              setStrokingColor(rgb(c.r, c.g, c.b)),
              setLineWidth(w),
              setDashPattern(
                first.kind === "dotted" ? [w, w] : [w * 3, w * 2],
                0,
              ),
              ...pathOps(
                b.x + half,
                b.yb + half,
                b.w - w,
                b.h - w,
                radii && insetRadii(radii, half, half, half, half),
              ),
              stroke(),
              popGraphicsState(),
            );
          } else {
            const ops = [...pathOps(b.x, b.yb, b.w, b.h, radii)];
            const iw = b.w - l - r;
            const ih = b.h - t - bo;
            if (iw > 0 && ih > 0)
              ops.push(
                ...pathOps(
                  b.x + l,
                  b.yb + bo,
                  iw,
                  ih,
                  radii && insetRadii(radii, t, r, bo, l),
                ),
              );
            fillOps(ops, colors[0]!, p.alpha, true);
          }
        } else {
          // Each side is a trapezoid that meets its neighbours on the corner's diagonal, as in a
          // browser. A box that is all border gives the triangles used for arrows and carets.
          const [x0, y0, x1, y1] = [b.x, b.yb, b.x + b.w, b.yb + b.h];
          // Round corners are cut out of longer trapezoids, which must reach past the inner curve.
          const m = radii ? Math.max(1, Math.min(b.w / (l + r || 1), b.h / (t + bo || 1))) : 1;
          const inner = {
            tl: [x0 + l * m, y1 - t * m],
            tr: [x1 - r * m, y1 - t * m],
            br: [x1 - r * m, y0 + bo * m],
            bl: [x0 + l * m, y0 + bo * m],
          } as const;
          const corners = [
            [[x0, y1], [x1, y1], inner.tr, inner.tl],
            [[x1, y1], [x1, y0], inner.br, inner.tr],
            [[x1, y0], [x0, y0], inner.bl, inner.br],
            [[x0, y0], [x0, y1], inner.tl, inner.bl],
          ] as const;
          if (radii) {
            const [iw, ih] = [b.w - l - r, b.h - t - bo];
            page.pushOperators(
              pushGraphicsState(),
              ...pathOps(b.x, b.yb, b.w, b.h, radii),
              ...(iw > 0 && ih > 0 ? pathOps(b.x + l, b.yb + bo, iw, ih, insetRadii(radii, t, r, bo, l)) : []),
              rawOp("W*"),
              endPath(),
            );
          }
          p.sides.forEach((s, i) => {
            if (s.w <= 0 || s.color.a <= 0) return;
            const [first, ...rest] = corners[i]!;
            fillOps([moveTo(first[0], first[1]), ...rest.map(([x, y]) => lineTo(x, y)), closePath()], s.color, p.alpha);
          });
          if (radii) page.pushOperators(popGraphicsState());
        }
      } else if (p.type === "vector") {
        // SVG user space -> page points, then each shape's own transform on top.
        const { sx, sy, tx, ty } = p.userToPx;
        const base: [number, number, number, number, number, number] = [
          k * sx,
          0,
          0,
          -k * sy,
          options.marginLeftPt + k * tx,
          originTopPt - k * (ty - top),
        ];
        for (const shape of p.shapes) {
          const ops: Operator[] = [
            pushGraphicsState(),
            ...withAlpha(page, p.alpha * shape.opacity),
            concatTransformationMatrix(...base),
            concatTransformationMatrix(...shape.matrix),
          ];
          if (shape.fill)
            ops.push(
              setFillingColor(rgb(shape.fill.r, shape.fill.g, shape.fill.b)),
            );
          if (shape.stroke) {
            ops.push(
              setStrokingColor(
                rgb(shape.stroke.r, shape.stroke.g, shape.stroke.b),
              ),
              setLineWidth(shape.strokeWidth),
              setLineCap(
                shape.cap === "round"
                  ? LineCapStyle.Round
                  : shape.cap === "square"
                    ? LineCapStyle.Projecting
                    : LineCapStyle.Butt,
              ),
              setLineJoin(
                shape.join === "round"
                  ? LineJoinStyle.Round
                  : shape.join === "bevel"
                    ? LineJoinStyle.Bevel
                    : LineJoinStyle.Miter,
              ),
            );
            if (shape.dash) ops.push(setDashPattern(shape.dash, 0));
          }
          for (const seg of shape.segments) {
            if (seg.op === "M") ops.push(moveTo(seg.x, seg.y));
            else if (seg.op === "L") ops.push(lineTo(seg.x, seg.y));
            else if (seg.op === "C")
              ops.push(
                appendBezierCurve(seg.x1, seg.y1, seg.x2, seg.y2, seg.x, seg.y),
              );
            else ops.push(closePath());
          }
          if (shape.fill && shape.stroke)
            ops.push(shape.evenOdd ? rawOp("B*") : fillAndStroke());
          else if (shape.fill) ops.push(shape.evenOdd ? rawOp("f*") : fill());
          else ops.push(stroke());
          ops.push(popGraphicsState());
          page.pushOperators(...ops);
        }
      } else if (p.type === "link") {
        if (p.dest !== undefined) {
          // A link inside the document: its target page may not exist yet, so it is added at the end.
          internalLinks.push({
            page,
            rect: [b.x, b.yb, b.x + b.w, b.yb + b.h],
            dest: p.dest,
          });
          continue;
        }
        // A real, clickable PDF link over the text/image, with no visible border.
        const annotation = pdfDoc.context.obj({
          Type: "Annot",
          Subtype: "Link",
          Rect: [b.x, b.yb, b.x + b.w, b.yb + b.h],
          Border: [0, 0, 0],
          A: { Type: "Action", S: "URI", URI: PDFString.of(p.href) },
        });
        page.node.addAnnot(pdfDoc.context.register(annotation));
      } else if (p.type === "image") {
        let embedded = p.bytes
          ? await embedBytes(p.bytes)
          : p.src && options.fetch !== false
            ? await images.embed(p.src, requiredWidth.get(p.src))
            : null;
        if (embedded && p.smooth) {
          const stream = pdfDoc.context.lookup(embedded.ref) as
            | { dict?: PDFDict }
            | undefined;
          stream?.dict?.set(PDFName.of("Interpolate"), PDFBool.True);
        }
        if (!embedded) continue;
        const fit = fitImage(
          p.naturalW ?? embedded.width,
          p.naturalH ?? embedded.height,
          p.w,
          p.h,
          p.fit,
          p.posX ?? 0.5,
          p.posY ?? 0.5,
        );
        const needsClip = p.fit !== "fill" || hasRadius(p.radii);
        if (needsClip) {
          page.pushOperators(
            pushGraphicsState(),
            ...pathOps(b.x, b.yb, b.w, b.h, scaleRadii(p.radii, k)),
            clip(),
            endPath(),
          );
        }
        page.drawImage(embedded, {
          x: X(p.x + fit.x),
          y: Y(p.y + fit.y + fit.h),
          width: fit.w * k,
          height: fit.h * k,
          ...(p.alpha < 0.999 ? { opacity: p.alpha } : {}),
        });
        if (needsClip) page.pushOperators(popGraphicsState());
      } else if (p.type === "text") {
        const size = p.style.fontSizePt * fs;
        const run = { ...p.style, text: p.text, fontSizePt: size };
        const alpha = p.alpha * p.style.color.a;
        // No font has every character, but the browser drew the word: use its picture, with the
        // text invisibly over it so copying, searching and screen readers still find the words.
        const picture = p.raster && !fonts.covers(p.style, p.text) ? await embedBytes(p.raster) : null;
        if (picture) {
          page.drawImage(picture, {
            x: X(p.x),
            y: Y(p.y + p.h),
            width: p.w * k,
            height: p.h * k,
            ...(alpha < 0.999 ? { opacity: alpha } : {}),
          });
          hiddenText.draw(page, p.text, X(p.x), Y(p.baseline), p.w * k, size);
        } else drawRunText(page, fonts, run, X(p.x), Y(p.baseline), {
          opacity: alpha,
          letterSpacingPt: p.style.letterSpacingPt * fs,
          ...(p.place ? {} : { targetWidthPt: p.w * k }),
          ...(p.style.stroke ? { stroke: { widthPt: p.style.stroke.w * k, color: p.style.stroke.color } } : {}),
          ...(p.style.smallCaps ? { smallCaps: p.style.smallCaps } : {}),
        });
        // Decorations: a band per line, in the decoration colour (the text colour by default).
        const thick = p.style.decoThickness ? p.style.decoThickness * k : Math.max(0.4, size * 0.06);
        const decoColor = p.style.decoColor ?? p.style.color;
        const decoAlpha = p.alpha * decoColor.a;
        const decoStyle = p.style.decoStyle ?? "solid";
        const x0 = X(p.x);
        const x1 = X(p.x) + p.w * k;
        const line = (y: number, dash: number[], cap: 0 | 1, path?: Operator[]) =>
          page.pushOperators(
            pushGraphicsState(),
            ...withAlpha(page, decoAlpha),
            setStrokingColor(rgb(decoColor.r, decoColor.g, decoColor.b)),
            setLineWidth(thick),
            setLineCap(cap),
            setDashPattern(dash, 0),
            ...(path ?? [moveTo(x0, y), lineTo(x1, y)]),
            stroke(),
            popGraphicsState(),
          );
        const band = (offsetFromBaseline: number) => {
          const y = Y(p.baseline) + offsetFromBaseline;
          if (decoStyle === "dotted") line(y, [0, thick * 2], 1);
          else if (decoStyle === "dashed") line(y, [thick * 3, thick * 2], 0);
          else if (decoStyle === "wavy") {
            // A wave a few line-widths long and tall, as browsers draw it.
            const len = Math.max(2, thick * 4);
            const amp = Math.max(0.6, thick * 1.2);
            const path: Operator[] = [moveTo(x0, y)];
            for (let x = x0, up = true; x < x1; x += len / 2, up = !up) {
              const xe = Math.min(x1, x + len / 2);
              const dy = up ? amp : -amp;
              path.push(appendBezierCurve(x + (xe - x) / 3, y + dy, x + ((xe - x) * 2) / 3, y + dy, xe, y));
            }
            line(y, [], 1, path);
          } else if (decoStyle === "double") {
            fillOps(pathOps(x0, y - thick * 1.5, p.w * k, thick, null), decoColor, decoAlpha);
            fillOps(pathOps(x0, y + thick * 0.5, p.w * k, thick, null), decoColor, decoAlpha);
          } else fillOps(pathOps(x0, y - thick / 2, p.w * k, thick, null), decoColor, decoAlpha);
        };
        if (p.style.underline) band(-size * 0.11);
        if (p.style.strike) band(size * 0.3);
        if (p.style.overline) band(p.style.ascent * k * 0.95);
      }
      } finally {
        if (tagged) tagger!.end(page);
      }
    }

    // Close the region clip.
    page.pushOperators(popGraphicsState());
  }

  for (const slice of slices) {
    const page = pdfDoc.addPage([options.pageWidthPt, options.pageHeightPt]);
    pageRefs.push(page.ref);

    if (options.pageBackground) {
      if (tagger) page.pushOperators(artifactStart());
      page.drawRectangle({
        x: 0,
        y: 0,
        width: options.pageWidthPt,
        height: options.pageHeightPt,
        color: rgb(
          options.pageBackground.r,
          options.pageBackground.g,
          options.pageBackground.b,
        ),
      });
      if (tagger) page.pushOperators(artifactEnd());
    }

    if (slice.repeat) {
      // The table's header goes at the top of the page; the page's own slice starts below it.
      const { headTop, headBottom } = slice.repeat;
      const reservedPt = (headBottom - headTop) * k;
      await drawRegion(
        page,
        slice.top,
        slice.bottom,
        contentTopPt - reservedPt,
        { yb: options.marginBottomPt, h: pageContentHeightPt - reservedPt },
        true,
      );
      await drawRegion(
        page,
        headTop,
        headBottom,
        contentTopPt,
        { yb: contentTopPt - reservedPt, h: reservedPt },
        false,
      );
    } else {
      await drawRegion(
        page,
        slice.top,
        slice.bottom,
        contentTopPt,
        { yb: options.marginBottomPt, h: pageContentHeightPt },
        true,
      );
    }
  }
  const pageCount = slices.length;

  // Where a document position (CSS px) ends up: its page and its height on that page.
  const locate = (y: number): { page: number; yPt: number } => {
    let i = slices.findIndex((s) => y >= s.top - 0.5 && y < s.bottom - 0.5);
    if (i < 0) i = y < 0 ? 0 : slices.length - 1;
    const s = slices[i]!;
    const reservedPt = s.repeat
      ? (s.repeat.headBottom - s.repeat.headTop) * k
      : 0;
    const yPt = contentTopPt - reservedPt - (Math.max(y, s.top) - s.top) * k;
    return { page: i, yPt: Math.min(options.pageHeightPt, yPt + 4) };
  };
  const destination = (y: number) => {
    const at = locate(y);
    return pdfDoc.context.obj([
      pageRefs[at.page]!,
      PDFName.of("XYZ"),
      PDFNull,
      at.yPt,
      PDFNull,
    ]);
  };

  // Links to a place inside the document.
  for (const link of internalLinks) {
    const anchors = layout.anchors ?? {};
    // Own ids only: a link to "constructor" must not find Object's.
    const y = Object.prototype.hasOwnProperty.call(anchors, link.dest) ? anchors[link.dest] : undefined;
    if (typeof y !== "number") continue;
    const annotation = pdfDoc.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: link.rect,
      Border: [0, 0, 0],
      Dest: destination(y),
    });
    link.page.node.addAnnot(pdfDoc.context.register(annotation));
  }

  // The watermark, centred on each page and turned.
  if (wm && watermarkRun) {
    pdfDoc.getPages().forEach((page, i) => {
      const text = fillTemplate(wm.text, {
        page: String(i + 1),
        pages: String(pageCount),
        title: options.title ?? "",
        date: options.date ?? "",
      });
      if (!text) return;
      const run = { ...watermarkRun, fontSizePt: wm.fontSize, color: wm.color, text };
      let width = text.length * wm.fontSize * 0.55;
      try {
        width = fonts.resolve(run).widthOfTextAtSize(text, wm.fontSize);
      } catch {
        /* estimate */
      }
      const a = (wm.angle * Math.PI) / 180;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      // The text's centre (half its width along, a third of its size up) on the page centre.
      const cx = options.pageWidthPt / 2 - (cos * width) / 2 + (sin * wm.fontSize * 0.35);
      const cy = options.pageHeightPt / 2 - (sin * width) / 2 - (cos * wm.fontSize * 0.35);
      page.pushOperators(artifactStart(), pushGraphicsState(), concatTransformationMatrix(cos, sin, -sin, cos, cx, cy));
      drawRunText(page, fonts, run, 0, 0, { opacity: wm.opacity });
      page.pushOperators(popGraphicsState(), artifactEnd());
    });
  }

  // Headers and footers, now that the page count is known.
  if (options.header || options.footer) {
    const pages = pdfDoc.getPages();
    pages.forEach((page, i) => {
      const values = {
        page: String(i + 1),
        pages: String(pageCount),
        title: options.title ?? "",
        date: options.date ?? "",
      };
      if (tagger) page.pushOperators(artifactStart());
      if (options.header)
        drawDecoration(page, options.header, values, "header");
      if (options.footer)
        drawDecoration(page, options.footer, values, "footer");
      if (tagger) page.pushOperators(artifactEnd());
    });
  }

  // The bookmark outline, from the document's headings.
  if (options.outlineLevels && layout.headings?.length && pageCount > 0) {
    const entries = layout.headings
      .filter((h) => h.level <= options.outlineLevels! && h.text.trim())
      .map((h) => ({ ...h, dest: destination(h.y) }));
    if (entries.length) addOutline(pdfDoc, entries);
  }

  hiddenText.finish();
  tagger?.finish(options.metadata?.language);
  if (deflate) useDeflate(pdfDoc, deflate);
  applyMetadata(pdfDoc, options.metadata);

  images.finish();
  if (options.encrypt) {
    // Object streams would be written after encryption, unencrypted: off for a protected file.
    await encryptDocument(pdfDoc, options.encrypt);
    return { bytes: await pdfDoc.save({ useObjectStreams: false }), warnings, pageCount };
  }
  return { bytes: await pdfDoc.save(), warnings, pageCount };

  function drawDecoration(
    page: PDFPage,
    deco: PageDecoration,
    values: Record<string, string>,
    where: "header" | "footer",
  ): void {
    const size = deco.fontSize;
    const run = {
      fontFamily: deco.fontFamily,
      fontWeight: 400,
      bold: false,
      italic: false,
      fontSizePt: size,
      color: deco.color,
    };
    const font = fonts.resolve(run);
    // Vertically centred in the margin band.
    const band =
      where === "header" ? options.marginTopPt : options.marginBottomPt;
    const y =
      where === "header"
        ? options.pageHeightPt - band / 2 - size * 0.35
        : band / 2 - size * 0.35;
    const left = options.marginLeftPt;
    const right = options.pageWidthPt - options.marginLeftPt;
    for (const align of ["left", "center", "right"] as const) {
      const template = deco[align];
      if (!template) continue;
      const text = fillTemplate(template, values);
      if (!text) continue;
      let width = 0;
      try {
        width = font.widthOfTextAtSize(text, size);
      } catch {
        width = text.length * size * 0.5;
      }
      const x =
        align === "left"
          ? left
          : align === "right"
            ? right - width
            : (left + right - width) / 2;
      drawRunText(page, fonts, { ...run, text }, x, y);
    }
  }
}

/** A header or footer line: text on the left, centre and/or right, with `{page}`-style tokens. */
export type PageDecoration = {
  left?: string;
  center?: string;
  right?: string;
  fontSize: number;
  color: { r: number; g: number; b: number };
  fontFamily: string;
};

export type PdfMetadata = {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string[];
  creator?: string;
  language?: string;
};

/** Replaces `{page}`, `{pages}`, `{title}` and `{date}`; leaves anything else as written. */
export function fillTemplate(
  template: string,
  values: Record<string, string>,
): string {
  return template.replace(/\{(page|pages|title|date)\}/g, (_, key: string) =>
    values[key] ?? "",
  );
}

function applyMetadata(pdfDoc: PDFDocument, meta: PdfMetadata | undefined) {
  pdfDoc.setProducer("@kaisarsofi/html-to-pdf");
  pdfDoc.setCreator(meta?.creator || "@kaisarsofi/html-to-pdf");
  if (!meta) return;
  if (meta.title) pdfDoc.setTitle(meta.title, { showInWindowTitleBar: true });
  if (meta.author) pdfDoc.setAuthor(meta.author);
  if (meta.subject) pdfDoc.setSubject(meta.subject);
  if (meta.keywords?.length) pdfDoc.setKeywords(meta.keywords);
  if (meta.language) pdfDoc.setLanguage(meta.language);
}

/** Writes a nested bookmark outline: each heading sits under the nearest earlier heading of a higher level. */
function addOutline(
  pdfDoc: PDFDocument,
  entries: { level: number; text: string; dest: ReturnType<PDFDocument["context"]["obj"]> }[],
): void {
  type Node = {
    entry: (typeof entries)[number] | null;
    ref: PDFRef;
    children: Node[];
  };
  const ctx = pdfDoc.context;
  const root: Node = { entry: null, ref: ctx.nextRef(), children: [] };
  const stack: Node[] = [root];
  for (const entry of entries) {
    while (
      stack.length > 1 &&
      stack[stack.length - 1]!.entry!.level >= entry.level
    )
      stack.pop();
    const node: Node = { entry, ref: ctx.nextRef(), children: [] };
    stack[stack.length - 1]!.children.push(node);
    stack.push(node);
  }
  const count = (n: Node): number =>
    n.children.reduce((sum, c) => sum + 1 + count(c), 0);
  const write = (parent: Node) => {
    parent.children.forEach((node, i) => {
      const dict: Record<string, unknown> = {
        Title: PDFHexString.fromText(
          node.entry!.text.replace(/\s+/g, " ").trim().slice(0, 200),
        ),
        Parent: parent.ref,
        Dest: node.entry!.dest,
      };
      if (i > 0) dict.Prev = parent.children[i - 1]!.ref;
      if (i < parent.children.length - 1)
        dict.Next = parent.children[i + 1]!.ref;
      if (node.children.length) {
        dict.First = node.children[0]!.ref;
        dict.Last = node.children[node.children.length - 1]!.ref;
        dict.Count = count(node);
      }
      ctx.assign(node.ref, ctx.obj(dict as never));
      write(node);
    });
  };
  write(root);
  ctx.assign(
    root.ref,
    ctx.obj({
      Type: "Outlines",
      First: root.children[0]!.ref,
      Last: root.children[root.children.length - 1]!.ref,
      Count: count(root),
    }),
  );
  pdfDoc.catalog.set(PDFName.of("Outlines"), root.ref);
}
