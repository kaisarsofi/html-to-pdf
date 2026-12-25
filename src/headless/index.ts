/**
 * @kaisarsofi/html-to-pdf/headless
 *
 * PDFs a server starts on its own (a nightly report, a webhook, an email attachment), when no
 * user's browser is there to measure the document. You bring a headless page, from Playwright or
 * Puppeteer; it only measures (a 17 KB script is injected), and the PDF is written here in Node by
 * the same `renderLayout()` the browser-to-server path uses, so the output is the same:
 *
 *   import { chromium } from 'playwright';
 *   import { pdfFromPage } from '@kaisarsofi/html-to-pdf/headless';
 *
 *   const browser = await chromium.launch();           // once, reused for every PDF
 *   const page = await browser.newPage();
 *   const { bytes } = await pdfFromPage(page, { html, selector: '#invoice' });
 *   await page.close();
 *
 * Node only (it reads the injected script from disk). For the cheapest path, measure in the user's
 * browser with `extractLayout()` instead and send the layout to `renderLayout()`.
 */

import type { PdfConfig, PdfResult } from "../config.js";
import type { PdfLayout } from "../core/wire.js";
import { renderLayout, type RenderLayoutOptions } from "../render-layout.js";

/**
 * The part of a Playwright or Puppeteer `Page` this uses. Both libraries' pages fit as they are.
 */
export type HeadlessPage = {
  setContent(html: string, options?: { waitUntil?: "load" }): Promise<unknown>;
  goto(url: string, options?: { waitUntil?: "load" }): Promise<unknown>;
  addScriptTag(options: { content: string }): Promise<unknown>;
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
};

export type FromPageOptions = {
  /** HTML to load into the page. Relative URLs in it resolve against `about:blank` unless it has a `<base href>`. */
  html?: string;
  /** A URL to open instead. Leave both out to measure the page as it already is. */
  url?: string;
  /** The element to turn into a PDF. Default 'body'. */
  selector?: string;
  /**
   * The same options `generatePdf` takes (page size, margins, header and footer, metadata...).
   * Only plain data crosses into the page: `images.loader` and `fontkit` are not available here.
   */
  config?: PdfConfig;
};

let measureScript: Promise<string> | null = null;
function loadMeasureScript(): Promise<string> {
  measureScript ??= (async () => {
    // A computed specifier, so bundlers leave Node's fs alone.
    const fsModule = "node:fs/promises";
    const { readFile } = (await import(/* @vite-ignore */ fsModule)) as {
      readFile(path: URL, encoding: "utf8"): Promise<string>;
    };
    return readFile(new URL("./measure.js", import.meta.url), "utf8");
  })();
  return measureScript;
}

/** Plain data only: functions cannot be sent into a page. */
function sendable(config: PdfConfig = {}): PdfConfig {
  const { fontkit: _fontkit, images, ...rest } = config;
  const out: PdfConfig = { ...rest, logWarnings: false };
  if (images) {
    const { loader: _loader, ...plain } = images;
    // Puppeteer sends arguments as JSON, which has no Infinity.
    for (const key of ["maxSvgShapes", "maxWordPictures"] as const) {
      if (plain[key] === Infinity) plain[key] = Number.MAX_SAFE_INTEGER;
    }
    out.images = plain;
  }
  return out;
}

/** Loads `html` or `url` (if given) into `page`, measures `selector`, and returns its layout. */
export async function extractFromPage(
  page: HeadlessPage,
  options: FromPageOptions = {},
): Promise<PdfLayout> {
  if (options.html !== undefined)
    await page.setContent(options.html, { waitUntil: "load" });
  else if (options.url !== undefined)
    await page.goto(options.url, { waitUntil: "load" });

  await page.addScriptTag({ content: await loadMeasureScript() });
  const json = await page.evaluate(
    async ({ selector, config }) => {
      await document.fonts?.ready;
      const lib = (globalThis as unknown as {
        __htmlToPdf: {
          extractLayout: (s: string, c: unknown) => Promise<unknown>;
        };
      }).__htmlToPdf;
      return JSON.stringify(await lib.extractLayout(selector, config));
    },
    { selector: options.selector ?? "body", config: sendable(options.config) },
  );
  return JSON.parse(json) as PdfLayout;
}

/**
 * Loads `html` or `url` into a headless `page`, measures `selector`, and writes the PDF in Node.
 * `options` also takes everything `renderLayout` does (fonts, limits, overriding config).
 */
export async function pdfFromPage(
  page: HeadlessPage,
  options: FromPageOptions & RenderLayoutOptions = {},
): Promise<PdfResult> {
  const { html, url, selector, config, ...render } = options;
  const layout = await extractFromPage(page, {
    ...(html !== undefined ? { html } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(selector !== undefined ? { selector } : {}),
    ...(config !== undefined ? { config } : {}),
  });
  return renderLayout(layout, render);
}
