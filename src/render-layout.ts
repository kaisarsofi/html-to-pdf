/**
 * renderLayout: a layout measured by `extractLayout()` in a browser, written as a PDF anywhere
 * (Node, Bun, Deno, a serverless function, a worker). No browser, no DOM, no network.
 */

import { unpackLayout } from "./core/pack.js";
import {
  resolveConfig,
  type PdfConfig,
  type PdfResult,
} from "./config.js";
import type { FontSource } from "./core/font-registry.js";
import { renderLayoutPdf } from "./core/render.js";
import {
  browserConfig,
  deserializeFonts,
  toLayout,
  validateLayout,
  type LayoutConfig,
  type LayoutLimits,
  type PdfLayout,
  type WirePrim,
  type WireTextPrim,
  LayoutError,
} from "./core/wire.js";
import { resolveLimits } from "./core/limits.js";
import { loadBundledInter } from "./fonts/bundled.js";
import { onPool, type PoolOption } from "./on-pool.js";

export type RenderLayoutOptions = PoolOption & {
  /**
   * Options that override the ones the layout was extracted with, field by field (`page` merges
   * one level deep). On a server, set here whatever the client must not decide: a fixed footer,
   * the page size, the metadata, a password (`protect`).
   */
  config?: LayoutConfig & Pick<PdfConfig, "protect">;
  /** Ignore the layout's own options entirely and use only `config`. Default false. */
  ignoreLayoutConfig?: boolean;
  /** Extra fonts to embed, as bytes (a server reads them from disk). They take precedence. */
  fonts?: FontSource[];
  /** Fonts for characters nothing else can draw, as bytes. */
  fallbackFonts?: FontSource[];
  /** Use the bundled Inter when the layout asks for it. Default true. */
  bundledInter?: boolean;
  /** Overrides the automatically loaded fontkit. */
  fontkit?: unknown;
  /**
   * How much the layout may ask for: raise, lower, or switch off with `Infinity`. What you leave out
   * keeps its default (`DEFAULT_LIMITS`). Yours only: a layout cannot change them.
   */
  limits?: LayoutLimits;
  /**
   * Text the server writes itself, by `data-pdf-field` name: `{ total: '₹12,400', name: 'A. Khan' }`.
   * Whatever the browser sent for these elements is thrown away, so a user who edits the page
   * cannot change them. Each value is one line, aligned as the element's text was.
   */
  fields?: Record<string, string | number>;
  /**
   * Refuse a layout that lacks one of `fields` (a user may delete an element before it is
   * measured). Default true.
   */
  requireFields?: boolean;
};

/**
 * Replaces the words of each `data-pdf-field` element with the server's value: one word, at the
 * field's first word's line, in its style, marked to be aligned in the element's box.
 */
export function applyFields(
  wire: PdfLayout,
  values: Record<string, string | number>,
  require = true,
  limits?: LayoutLimits,
): PdfLayout {
  const { maxTextLength } = resolveLimits(limits);
  const boxes = wire.fields ?? [];
  const wanted = new Map<string, string>();
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== "string" && typeof value !== "number") {
      throw new LayoutError(`field "${name}" must be given a string or a number`);
    }
    const text = String(value).replace(/[\r\n\t]+/g, " ");
    if (text.length > maxTextLength) {
      throw new LayoutError(`field "${name}" has ${text.length} characters, more than the limit of ${maxTextLength}; raise limits.maxTextLength`);
    }
    wanted.set(name, text);
  }
  const found = new Set<string>();
  const firstWord = new Map<number, number>();
  const prims: WirePrim[] = [];
  wire.prims.forEach((p) => {
    const field = (p as { field?: number }).field;
    const box = field !== undefined ? boxes[field] : undefined;
    const text = box ? wanted.get(box.name) : undefined;
    if (!box || text === undefined) {
      prims.push(p);
      return;
    }
    // The browser's picture of a word, or its shadow, would show the old text.
    if (p.type !== "text") return;
    found.add(box.name);
    if (firstWord.has(field!)) return;
    firstWord.set(field!, prims.length);
    const { rasterRef: _picture, ...word } = p as WireTextPrim;
    prims.push({ ...word, text, x: box.x, w: box.w, place: box.align } as WirePrim);
  });
  if (require) {
    const missing = [...wanted.keys()].filter((name) => !found.has(name));
    if (missing.length) {
      throw new LayoutError(
        `the page has no data-pdf-field element with text for ${missing.map((m) => `"${m}"`).join(", ")}`,
      );
    }
  }
  return { ...wire, prims };
}

function mergeConfig(
  base: LayoutConfig,
  over: LayoutConfig | undefined,
): LayoutConfig {
  if (!over) return base;
  return {
    ...base,
    ...over,
    ...(base.page || over.page ? { page: { ...base.page, ...over.page } } : {}),
    ...(base.metadata || over.metadata
      ? { metadata: { ...base.metadata, ...over.metadata } }
      : {}),
  };
}

/**
 * Writes a PDF from a layout made by `extractLayout()`. Accepts the layout object or its JSON text.
 * The layout is validated first (`LayoutError` if it is malformed or over a limit); URLs in it are
 * never fetched, and only http, https, mailto and tel links are kept.
 */
export async function renderLayout(
  input: PdfLayout | string | Uint8Array | ArrayBuffer,
  options: RenderLayoutOptions = {},
): Promise<PdfResult> {
  return onPool(options, (pool) => pool.renderLayout(input, options), () => renderHere(input, options));
}

async function renderHere(
  input: PdfLayout | string | Uint8Array | ArrayBuffer,
  options: RenderLayoutOptions,
): Promise<PdfResult> {
  const limits = resolveLimits(options.limits);
  // Bytes: the request body as it arrived, gzipped by packLayout() or plain JSON.
  const source =
    input instanceof Uint8Array || input instanceof ArrayBuffer
      ? await unpackLayout(
          input instanceof Uint8Array ? input : new Uint8Array(input),
          limits.maxLayoutBytes,
        )
      : input;
  let wire = validateLayout(source, limits);
  if (options.fields) wire = applyFields(wire, options.fields, options.requireFields !== false, limits);
  const requested = options.ignoreLayoutConfig
    ? (options.config ?? {})
    : mergeConfig(browserConfig(wire.config), options.config);
  const config: PdfConfig = {
    ...requested,
    layout: "preserve",
    render: false,
    logWarnings: false,
    ...(options.fontkit ? { fontkit: options.fontkit } : {}),
  };
  const cfg = resolveConfig(config);

  let fonts: FontSource[] = [
    ...(options.fonts ?? []),
    ...deserializeFonts(wire.fonts),
  ];
  let fallbackFonts: FontSource[] = [
    ...(options.fallbackFonts ?? []),
    ...deserializeFonts(wire.fallbackFonts),
  ];
  if (wire.bundledInter && options.bundledInter !== false) {
    const inter = await loadBundledInter();
    fonts = [...fonts, ...inter.fonts];
    fallbackFonts = [...fallbackFonts, ...inter.fallbackFonts];
  }

  return renderLayoutPdf(toLayout(wire), cfg, {
    fonts,
    fallbackFonts,
    ...(wire.title ? { title: wire.title } : {}),
    ...(wire.language ? { language: wire.language } : {}),
    fetch: false,
    warnings: wire.warnings,
    maxPages: limits.maxPages,
    maxUnpackedFontBytes: limits.maxUnpackedFontBytes,
  });
}
