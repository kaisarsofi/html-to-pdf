/**
 * Browser test harness.
 *
 * Runs the real library in headless Chromium against the pages in examples/, and reads the PDFs it
 * makes back with pdf.js. Every request is answered from this repository: `/dist/index.js` is a
 * self-contained bundle built from src/, and anything off-site is refused, so the tests are offline
 * and deterministic.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ORIGIN = 'http://html-to-pdf.test';
const bundlePath = path.join(root, 'test', 'browser', '.cache', 'html-to-pdf.js');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.json': 'application/json',
};

let bundleBuilt = false;
function ensureBundle() {
  if (bundleBuilt) return;
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-browser-bundle.mjs'), bundlePath], {
    stdio: 'ignore',
  });
  bundleBuilt = true;
}

/** The engine under test: HTML_TO_PDF_BROWSER=chromium (default), firefox or webkit. */
export const ENGINE = process.env.HTML_TO_PDF_BROWSER || 'chromium';

/** Starts the browser under test. Close it with `browser.close()`. */
export async function launch() {
  ensureBundle();
  // Loaded only here: unit tests read PDFs with this file on Node 18, which Playwright refuses.
  const engine = { chromium: 1, firefox: 1, webkit: 1 }[ENGINE] && (await import('playwright'))[ENGINE];
  if (!engine) throw new Error(`unknown HTML_TO_PDF_BROWSER "${ENGINE}"`);
  // Linux Chromium rounds glyph widths to whole pixels, which no PDF does.
  return engine.launch(ENGINE === 'chromium' ? { args: ['--font-render-hinting=none'] } : {});
}

/**
 * Opens a page served from the repository. `html` serves a page made on the fly at `pathname`.
 * Returns the page; call the library inside it with `runInPage`.
 */
export async function openPage(browser, pathname, { html, viewport } = {}) {
  const context = await browser.newContext({ viewport: viewport ?? { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e));
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
    if (html !== undefined && url.pathname === pathname) {
      return route.fulfill({ status: 200, contentType: TYPES['.html'], body: html });
    }
    const file =
      url.pathname === '/dist/index.js' ? bundlePath : path.join(root, decodeURIComponent(url.pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return route.fulfill({ status: 404, body: 'not found' });
    }
    return route.fulfill({
      status: 200,
      contentType: TYPES[path.extname(file)] ?? 'application/octet-stream',
      body: fs.readFileSync(file),
    });
  });
  await page.goto(ORIGIN + pathname, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  page.pageErrors = errors;
  return page;
}

/**
 * Runs `fn(lib, arg)` inside the page, where `lib` is the library module. The result must be
 * serialisable; Uint8Array results come back as Uint8Array (they travel as base64).
 */
export async function runInPage(page, fn, arg) {
  const out = await page.evaluate(
    async ({ source, arg }) => {
      const lib = await import('/dist/index.js');
      // eslint-disable-next-line no-new-func
      const f = new Function(`return (${source})`)();
      const value = await f(lib, arg);
      const encode = (v) => {
        if (v instanceof Uint8Array) {
          let s = '';
          for (let i = 0; i < v.length; i += 0x8000) s += String.fromCharCode(...v.subarray(i, i + 0x8000));
          return { __bytes: btoa(s) };
        }
        if (Array.isArray(v)) return v.map(encode);
        if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]));
        return v;
      };
      return encode(value);
    },
    { source: fn.toString(), arg },
  );
  const decode = (v) => {
    if (v && typeof v === 'object' && typeof v.__bytes === 'string') return new Uint8Array(Buffer.from(v.__bytes, 'base64'));
    if (Array.isArray(v)) return v.map(decode);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
    return v;
  };
  return decode(out);
}

let pdfjs;
/**
 * Reads a PDF back: per page its size, its text items (with their position in PDF points, origin
 * bottom-left) and its link annotations, plus the document's metadata and outline.
 */
export async function inspectPdf(bytes) {
  // pdf.js needs this from Node 22; the package, which runs on Node 18, does not use it.
  Promise.withResolvers ??= function () {
    let resolve, reject;
    const promise = new this((a, b) => ((resolve = a), (reject = b)));
    return { promise, resolve, reject };
  };
  pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0, isEvalSupported: false })
    .promise;
  const resolveDest = async (dest) => {
    if (!dest) return null;
    const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!explicit) return null;
    return (await doc.getPageIndex(explicit[0])) + 1;
  };
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const [, , width, height] = page.view;
    const content = await page.getTextContent();
    const items = content.items
      .filter((it) => typeof it.str === 'string' && it.str.trim())
      .map((it) => ({
        str: it.str,
        x: it.transform[4],
        y: it.transform[5],
        size: Math.hypot(it.transform[2], it.transform[3]),
        width: it.width,
      }));
    const annotations = [];
    for (const a of await page.getAnnotations()) {
      if (a.subtype !== 'Link') continue;
      annotations.push({ url: a.url ?? null, rect: a.rect, destPage: await resolveDest(a.dest) });
    }
    pages.push({ width, height, items, text: items.map((it) => it.str).join(' '), annotations });
  }
  const meta = await doc.getMetadata();
  const readOutline = async (items) =>
    Promise.all(
      (items ?? []).map(async (it) => ({
        title: it.title,
        page: await resolveDest(it.dest),
        items: await readOutline(it.items),
      })),
    );
  const outline = await readOutline(await doc.getOutline());
  await doc.cleanup?.();
  return { pages, info: meta.info, outline };
}

/** All text of a PDF, pages joined. */
export const allText = (pdf) => pdf.pages.map((p) => p.text).join('\n');

/** The example pages with a #content element. */
export const EXAMPLES = fs
  .readdirSync(path.join(root, 'examples'))
  .filter((f) => f.endsWith('.html') && f !== 'index.html');

/** The BaseFont names of every font in a PDF (subset prefixes and pdf-lib's suffixes kept). */
export async function fontsOf(bytes) {
  const { PDFDocument, PDFDict, PDFName } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const names = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Font')) {
      const base = obj.get(PDFName.of('BaseFont'));
      if (base) names.push(base.decodeText ? base.decodeText() : String(base).replace(/^\//, ''));
    }
  }
  return [...new Set(names)];
}
