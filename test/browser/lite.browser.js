/** The lite engine's layout against the browser's, word by word. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { launch, openPage, ENGINE } from './harness.js';
import { BASE, CASES, PAINT } from './lite-cases.js';
import { fillTemplate, htmlToPdf, layoutHtml } from '../../dist/lite.js';

const WIDTH = 680; // CSS px
const FONTS = [400, 500, 600, 700]
  .map((w) => `@font-face { font-family: Inter; font-weight: ${w}; src: url(/assets/fonts/inter/Inter-latin-${w}.woff); }`)
  .join('\n');
/** What the engine does not do: kerning and ligatures. */
const PLAIN = 'body { font-kerning: none; font-variant-ligatures: none; font-feature-settings: "calt" 0; }';
const page0 = { size: { width: WIDTH * 0.75, height: 842 }, margin: 0, cssPageRule: false };

/** Words with the left edge and the vertical middle of their glyph boxes, in reading order of (y, x). */
const order = (words) => words.sort((a, b) => a.text.localeCompare(b.text) || Math.round(a.y / 4) - Math.round(b.y / 4) || a.x - b.x);

export async function liteWords(body) {
  const { layout, m } = await layoutHtml(body.includes('<html') ? body : `<style>${BASE}</style>${body}`, { page: page0 });
  const words = [];
  for (const p of layout.prims) {
    // List numbers are not in the page's text.
    if (p.type !== 'text' || /^\d+\.$/.test(p.text)) continue;
    const font = { fontFamily: p.style.fontFamily, fontWeight: p.style.fontWeight, bold: p.style.bold, italic: p.style.italic, sizePx: p.style.fontSizePt / 0.75 };
    const spacing = p.style.letterSpacingPt / 0.75;
    const width = (t) => m.width(t, font) + spacing * t.length;
    for (const w of p.text.matchAll(/[^\s\u00a0]+/g)) words.push({ text: w[0], x: p.x + width(p.text.slice(0, w.index)), y: p.y + p.h / 2 });
  }
  return { words: order(words), height: layout.height };
}

export async function browserWords(page) {
  const out = await page.evaluate(() => {
    const words = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement.closest('style')) continue;
      const tt = getComputedStyle(n.parentElement).textTransform;
      for (const m of n.data.matchAll(/\S+/g)) {
        // A word may be broken over lines: one entry for each part.
        let cur = null;
        for (let i = m.index; i < m.index + m[0].length; i++) {
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          const ch = tt === 'uppercase' || (tt === 'capitalize' && i === m.index) ? n.data[i].toUpperCase() : n.data[i];
          if (cur && Math.abs(cur.y - (r.top + r.height / 2)) < 2) cur.text += ch;
          else words.push((cur = { text: ch, x: r.left, y: r.top + r.height / 2 }));
        }
      }
    }
    return { words, height: document.body.getBoundingClientRect().bottom };
  });
  return { words: order(out.words), height: out.height };
}

/** What differs by more than `tolerance` px, as text. */
export function differences(a, b, tolerance = 2) {
  const out = [];
  const texts = (l) => l.words.map((w) => w.text).join(' ');
  if (texts(a) !== texts(b)) out.push(`words differ:\n  lite    ${texts(a)}\n  browser ${texts(b)}`);
  else {
    a.words.forEach((w, i) => {
      const v = b.words[i];
      if (Math.abs(w.x - v.x) > tolerance || Math.abs(w.y - v.y) > tolerance) {
        out.push(`"${w.text}" at ${w.x.toFixed(1)}, ${w.y.toFixed(1)}; the browser has it at ${v.x.toFixed(1)}, ${v.y.toFixed(1)}`);
      }
    });
  }
  return out.slice(0, 8);
}

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

/** Tables WebKit sizes unlike Chrome, which the engine follows. */
// ('svg text': WebKit draws it in the same place, but reports other positions.)
const CHROME_ONLY = new Set(['table auto', 'table spans', 'column shares', 'svg text']);

for (const [name, body] of Object.entries(CASES)) {
  test(`lite lays out like ${ENGINE}: ${name}`, { skip: ENGINE !== 'chromium' && CHROME_ONLY.has(name) }, async () => {
    const html = `<!doctype html><html><head><style>${FONTS}${BASE}</style></head><body>${body}</body></html>`;
    const page = await openPage(browser, '/lite.html', { html, viewport: { width: WIDTH, height: 900 } });
    const [lite, real] = [await liteWords(body), await browserWords(page)];
    await page.context().close();
    assert.deepEqual(differences(lite, real), []);
  });
}

for (const name of ['invoice', 'quote', 'statement', 'itinerary']) {
  test(`lite lays out like ${ENGINE}: the ${name} example`, async () => {
    const file = (ext) => fs.readFileSync(new URL(`../../examples/lite/${name}.${ext}`, import.meta.url), 'utf8');
    // In one font on both sides, and with every page's rows below each other.
    const filled = fillTemplate(file('html'), JSON.parse(file('json')))
      .replace(/font-family:[^;]+;/g, 'font-family: Inter; ')
      .replace(/<img [^>]+>/g, '');
    const page = await openPage(browser, '/lite.html', { html: filled.replace('</style>', `${FONTS}${PLAIN}</style>`), viewport: { width: WIDTH, height: 900 } });
    const [lite, real] = [await liteWords(filled), await browserWords(page)];
    await page.context().close();
    assert.deepEqual(differences(lite, real), []);
  });
}

for (const [name, body] of Object.entries(PAINT)) {
  test(`lite draws like chromium: ${name}`, { skip: ENGINE !== 'chromium' }, async () => {
    const page = await openPage(browser, '/lite.html', { html: `<!doctype html><style>body{margin:0;background:#fff}</style>${body}`, viewport: { width: WIDTH, height: 320 } });
    const shot = await page.screenshot();
    const { bytes, warnings } = await htmlToPdf(body, { page: { size: { width: WIDTH * 0.75, height: 240 }, margin: 0 } });
    assert.deepEqual(warnings, []);
    const worst = await page.evaluate(
      async ({ pdf, png }) => {
        const pdfjs = await import('/node_modules/pdfjs-dist/build/pdf.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = '/node_modules/pdfjs-dist/build/pdf.worker.mjs';
        const raw = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
        const doc = await pdfjs.getDocument({ data: raw(pdf), verbosity: 0 }).promise;
        const p = await doc.getPage(1);
        const viewport = p.getViewport({ scale: 4 / 3 });
        const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
        await p.render({ canvasContext: canvas.getContext('2d'), canvas, viewport }).promise;
        const real = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height });
        const img = new Image();
        img.src = `data:image/png;base64,${png}`;
        await img.decode();
        real.getContext('2d').drawImage(img, 0, 0);
        // By the average colour of 8 x 8 px, so that how edges are smoothed does not count.
        const data = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        const [a, b] = [data(canvas), data(real)];
        let max = { diff: 0 };
        for (let y = 0; y + 8 <= canvas.height; y += 8) {
          for (let x = 0; x + 8 <= canvas.width; x += 8) {
            const sum = [0, 0, 0];
            for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) for (let c = 0; c < 3; c++) {
              const k = ((y + j) * canvas.width + x + i) * 4 + c;
              sum[c] += a[k] - b[k];
            }
            const diff = Math.max(...sum.map((v) => Math.abs(v) / 64));
            if (diff > max.diff) max = { diff: Math.round(diff), x, y };
          }
        }
        return max;
      },
      { pdf: Buffer.from(bytes).toString('base64'), png: shot.toString('base64') },
    );
    await page.context().close();
    assert.ok(worst.diff <= 24, `differs by ${worst.diff} of 255 at ${worst.x}, ${worst.y}`);
  });
}
