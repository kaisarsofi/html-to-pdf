// Compares this package with html2pdf.js and Chrome's own print-to-PDF (page.pdf(), what Puppeteer
// and Gotenberg use) on the example documents, and writes docs/comparison.md.
//
//   npm run build && node scripts/compare.mjs
//
// Every number is measured here, on this machine, from the PDFs each tool produced: nothing is
// copied from anyone's marketing. Needs the Playwright Chromium (npx playwright install chromium).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { launch, openPage, runInPage, inspectPdf, EXAMPLES } from '../test/browser/harness.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html2pdfVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/html2pdf.js/package.json'), 'utf8')).version;
const ownVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

const browser = await launch();
const chromeVersion = browser.version();

/** Words visible in the document, to check which of them a PDF carries as text. */
const wordsOf = (page) =>
  page.evaluate(() => [...new Set((document.querySelector('#content').innerText || '').split(/\s+/).filter((w) => /^[A-Za-z]{4,}$/.test(w)))]);

/** Leaves only #content in the page, so every tool converts the same thing. */
const isolate = (page) =>
  page.evaluate(() => {
    const content = document.querySelector('#content');
    document.body.replaceChildren(content);
  });

async function measure(pdfBytes, words, ms) {
  const pdf = await inspectPdf(pdfBytes);
  const text = pdf.pages.map((p) => p.text).join(' ');
  const found = words.filter((w) => text.includes(w)).length;
  return {
    pages: pdf.pages.length,
    kb: pdfBytes.length / 1024,
    ms,
    text: words.length ? found / words.length : 1,
  };
}

const rows = [];
for (const file of EXAMPLES) {
  const result = {};

  // This package, default settings.
  {
    const page = await openPage(browser, `/examples/${file}`);
    const words = await wordsOf(page);
    await isolate(page);
    const out = await runInPage(page, async (lib) => {
      const t = performance.now();
      const r = await lib.generatePdf('#content', { logWarnings: false });
      return { bytes: r.bytes, ms: performance.now() - t };
    });
    result.ours = await measure(out.bytes, words, out.ms);
    result.words = words;
    await page.context().close();
  }

  // html2pdf.js: A4, the same 36pt margin, scale 2 for a sharp image.
  {
    const page = await openPage(browser, `/examples/${file}`);
    await isolate(page);
    await page.addScriptTag({ url: '/node_modules/html2pdf.js/dist/html2pdf.bundle.min.js' });
    const out = await page.evaluate(async () => {
      const t = performance.now();
      const buf = await window
        .html2pdf()
        .set({ margin: 36, jsPDF: { unit: 'pt', format: 'a4' }, html2canvas: { scale: 2 } })
        .from(document.querySelector('#content'))
        .outputPdf('arraybuffer');
      const bytes = new Uint8Array(buf);
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { b64: btoa(s), ms: performance.now() - t };
    });
    result.html2pdf = await measure(Buffer.from(out.b64, 'base64'), result.words, out.ms);
    await page.context().close();
  }

  // Chrome print: page.pdf(), A4, 36pt margins, backgrounds on.
  {
    const page = await openPage(browser, `/examples/${file}`);
    await isolate(page);
    const t = performance.now();
    const bytes = await page.pdf({ format: 'A4', margin: { top: '0.5in', bottom: '0.5in', left: '0.5in', right: '0.5in' }, printBackground: true });
    result.chrome = await measure(bytes, result.words, performance.now() - t);
    await page.context().close();
  }

  rows.push([file, result]);
  console.log(file, JSON.stringify({ ours: result.ours, html2pdf: result.html2pdf, chrome: result.chrome }));
}
await browser.close();

const pct = (x) => `${Math.round(x * 100)}%`;
const kb = (x) => (x >= 1024 ? `${(x / 1024).toFixed(1)} MB` : `${Math.round(x)} KB`);
const ms = (x) => `${Math.round(x)} ms`;
const sum = (tool, key) => rows.reduce((n, [, r]) => n + r[tool][key], 0);
const avg = (tool, key) => sum(tool, key) / rows.length;

const table = (title, key, fmt) => [
  `### ${title}`,
  '',
  '| Document | This package | html2pdf.js | Chrome `page.pdf()` |',
  '|---|---|---|---|',
  ...rows.map(([file, r]) => `| ${file.replace('.html', '')} | ${fmt(r.ours[key])} | ${fmt(r.html2pdf[key])} | ${fmt(r.chrome[key])} |`),
  '',
];

const md = [
  '# Comparison',
  '',
  `The example documents in [examples/](../examples/), converted by this package (${ownVersion}), by`,
  `[html2pdf.js](https://github.com/eKoopmans/html2pdf.js) ${html2pdfVersion}, and by Chrome's own`,
  `print-to-PDF (\`page.pdf()\`, which Puppeteer, Playwright and Gotenberg use), Chromium ${chromeVersion}.`,
  'Every tool got the same element, A4 pages and 36pt margins.',
  '',
  `Generated by \`node scripts/compare.mjs\` on ${new Date().toISOString().slice(0, 10)}, ${os.platform()} ${os.arch()}, Node ${process.version}.`,
  'Run it yourself; the numbers depend on the machine.',
  '',
  '## Summary',
  '',
  '| | This package | html2pdf.js | Chrome `page.pdf()` |',
  '|---|---|---|---|',
  `| Words in the PDF as real, selectable text | ${pct(avg('ours', 'text'))} | ${pct(avg('html2pdf', 'text'))} | ${pct(avg('chrome', 'text'))} |`,
  `| Total size of the ${rows.length} PDFs | ${kb(sum('ours', 'kb'))} | ${kb(sum('html2pdf', 'kb'))} | ${kb(sum('chrome', 'kb'))} |`,
  `| Average time per PDF | ${ms(avg('ours', 'ms'))} | ${ms(avg('html2pdf', 'ms'))} | ${ms(avg('chrome', 'ms'))} |`,
  '| Runs in the user\'s browser | Yes | Yes | No: needs a headless browser on a server |',
  '| Layout | The desktop layout as on screen | As on screen, as one image | Re-laid out with the print stylesheet |',
  '| Page breaks | Between lines, rows and cards | Every page height, through whatever is there | Chrome\'s print engine |',
  '',
  'Times for this package and html2pdf.js are measured inside the page. Chrome\'s is the `page.pdf()`',
  'call, without starting the browser or loading the page.',
  '',
  '## Per document',
  '',
  ...table('Words as selectable text', 'text', pct),
  ...table('Pages', 'pages', String),
  ...table('File size', 'kb', kb),
  ...table('Time', 'ms', ms),
  '## Reading the numbers',
  '',
  '- **Selectable text.** html2pdf.js draws the page into a canvas and puts that picture in the PDF,',
  '  so no word can be selected, searched, copied or read by a screen reader, and the files are large.',
  '  This package and Chrome both write real text.',
  '- **Pages are not a score.** This package fits the desktop layout (900 to 1200 CSS px wide) to the',
  '  page width, so its text comes out smaller than Chrome\'s, which re-lays the page out for print at',
  '  the paper\'s own width. That is why it uses fewer pages. Which one is right depends on whether',
  '  you want the screen layout (this package) or a print layout (Chrome).',
  '- **Speed.** Chrome\'s `page.pdf()` is faster once the browser and page are loaded. Starting a',
  '  headless browser takes seconds and hundreds of MB, so the comparison that matters depends on where',
  '  the PDF is made: in the user\'s browser, this package costs you nothing; on a server, writing a',
  '  measured layout needs no browser at all (see [server.md](./server.md)).',
  '- **File size.** Both vector tools embed only the glyphs used. Chrome\'s files are smaller on long',
  '  plain text; this package\'s are smaller where there are backgrounds, borders and tables.',
  '',
];
fs.writeFileSync(path.join(root, 'docs', 'comparison.md'), md.join('\n'));
console.log('wrote docs/comparison.md');
