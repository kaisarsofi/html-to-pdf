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
  DEFAULT_LIMITS,
  deserializeFonts,
  toLayout,
  validateLayout,
  type LayoutConfig,
  type LayoutLimits,
  type PdfLayout,
} from "./core/wire.js";
import { loadBundledInter } from "./fonts/bundled.js";

export type RenderLayoutOptions = {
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
  /** Caps on what the layout may contain; see `DEFAULT_LIMITS`. */
  limits?: LayoutLimits;
};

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
  const limits = options.limits ?? {};
  // Bytes: the request body as it arrived, gzipped by packLayout() or plain JSON.
  const source =
    input instanceof Uint8Array || input instanceof ArrayBuffer
      ? await unpackLayout(
          input instanceof Uint8Array ? input : new Uint8Array(input),
          limits.maxLayoutBytes ?? DEFAULT_LIMITS.maxLayoutBytes,
        )
      : input;
  const wire = validateLayout(source, limits);
  const requested = options.ignoreLayoutConfig
    ? (options.config ?? {})
    : mergeConfig(wire.config, options.config);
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
    maxPages: limits.maxPages ?? 1000,
  });
}
