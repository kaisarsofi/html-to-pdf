// Compares this package with the other ways to turn HTML into a PDF from JavaScript, on the example
// documents, and writes docs/comparison.md.
//
//   npm run build && node scripts/compare.mjs
//
// Every number is measured here, on this machine, from the PDFs each tool produced: nothing is
// copied from anyone's marketing. Needs the Playwright Chromium (npx playwright install chromium).
// The table of features and the advice around it are written by hand, below.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { nodeResolve } from './node-resolve.mjs';
import { launch, openPage, inspectPdf, EXAMPLES } from '../test/browser/harness.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const versionOf = (name) => JSON.parse(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8')).version;
const ownVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

// The two that ship as modules with bare imports, bundled as an app would.
const cache = path.join(root, 'test', 'browser', '.cache', 'compare');
for (const [name, contents] of Object.entries({
  snapdom: `export { snapdom } from '@zumer/snapdom'; export { pdf } from '@zumer/snapdom-pdf';`,
  jspdf: `export { jsPDF } from 'jspdf'; import html2canvas from 'html2canvas'; window.html2canvas = html2canvas;`,
})) {
  fs.mkdirSync(cache, { recursive: true });
  const entry = path.join(cache, `${name}.entry.mjs`);
  fs.writeFileSync(entry, contents);
  await build({ entryPoints: [entry], outfile: path.join(cache, `${name}.js`), bundle: true, plugins: [nodeResolve()], format: 'esm', platform: 'browser', logLevel: 'error' });
}

/**
 * Each tool, run inside the page on #content: A4, 36pt margins where it has them, a scale of 2 where
 * it takes pictures, everything else as it comes. Returns the PDF as an ArrayBuffer or bytes.
 */
const TOOLS = {
  ours: {
    name: 'This package',
    setup: `const { generatePdf } = await import('/dist/index.js');`,
    run: `return (await generatePdf('#content', { logWarnings: false })).bytes;`,
  },
  dompdf: {
    name: 'dompdf.js',
    link: 'https://github.com/lmn1919/dompdf.js',
    version: versionOf('dompdf.js'),
    setup: `await script('/node_modules/dompdf.js/dist/dompdf.min.js'); const dompdf = window.dompdf.default ?? window.dompdf;`,
    run: `return (await dompdf(el, { format: 'a4', pagination: true, backgroundColor: '#ffffff' })).arrayBuffer();`,
  },
  snapdom: {
    name: 'SnapDOM PDF',
    link: 'https://github.com/zumerlab/snapdom-pdf',
    version: versionOf('@zumer/snapdom-pdf'),
    setup: `const { snapdom, pdf } = await import('/test/browser/.cache/compare/snapdom.js');`,
    run: `const shot = await snapdom(el, { plugins: [pdf()], embedFonts: true, dpr: 2 });
      return (await shot.toPdf({ page: 'a4', margin: 36 })).arrayBuffer();`,
  },
  jspdf: {
    name: 'jsPDF `html()`',
    link: 'https://github.com/parallax/jsPDF',
    version: versionOf('jspdf'),
    setup: `const { jsPDF } = await import('/test/browser/.cache/compare/jspdf.js');`,
    run: `const doc = new jsPDF({ unit: 'pt', format: 'a4' });
      await doc.html(el, { margin: 36, width: 523, windowWidth: el.scrollWidth, autoPaging: 'text' });
      return doc.output('arraybuffer');`,
  },
  html2pdf: {
    name: 'html2pdf.js',
    link: 'https://github.com/eKoopmans/html2pdf.js',
    version: versionOf('html2pdf.js'),
    setup: `await script('/node_modules/html2pdf.js/dist/html2pdf.bundle.min.js');`,
    run: `return window.html2pdf().set({ margin: 36, jsPDF: { unit: 'pt', format: 'a4' }, html2canvas: { scale: 2 } }).from(el).outputPdf('arraybuffer');`,
  },
  chrome: { name: 'Chrome `page.pdf()`' },
};

const inPage = (tool) => `(async () => {
  const script = (src) => new Promise((ok, no) => {
    const s = Object.assign(document.createElement('script'), { src, onload: ok, onerror: no });
    document.head.append(s);
  });
  ${tool.setup}
  const el = document.querySelector('#content');
  const start = performance.now();
  const bytes = new Uint8Array(await (async () => { ${tool.run} })());
  const ms = performance.now() - start;
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { b64: btoa(s), ms };
})()`;

/** Characters drawn as letters, and those only laid invisibly over a picture of the page. */
async function letters(bytes) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  let drawn = 0;
  let hidden = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const ops = await (await doc.getPage(i)).getOperatorList();
    const saved = [];
    let mode = 0;
    ops.fnArray.forEach((fn, n) => {
      const args = ops.argsArray[n];
      if (fn === pdfjs.OPS.save) saved.push(mode);
      else if (fn === pdfjs.OPS.restore) mode = saved.pop() ?? 0;
      else if (fn === pdfjs.OPS.setTextRenderingMode) mode = args[0];
      else if (fn === pdfjs.OPS.showText) {
        const count = args[0].filter((g) => typeof g === 'object' && g && String(g.unicode).trim()).length;
        if (mode === 3 || mode === 7) hidden += count;
        else drawn += count;
      }
    });
  }
  return drawn + hidden ? drawn / (drawn + hidden) : 0;
}

async function measure(bytes, words, ms) {
  const pdf = await inspectPdf(bytes);
  const text = pdf.pages.map((p) => p.text).join(' ');
  return {
    pages: pdf.pages.length,
    kb: bytes.length / 1024,
    ms,
    text: words.length ? words.filter((w) => text.includes(w)).length / words.length : 1,
    letters: await letters(bytes),
  };
}

const out = process.argv[2]; // a folder to keep the PDFs in, to look at them
if (out) fs.mkdirSync(out, { recursive: true });
const browser = await launch();
const chromeVersion = browser.version();
const rows = [];
for (const file of EXAMPLES) {
  const result = {};
  for (const [id, tool] of Object.entries(TOOLS)) {
    const page = await openPage(browser, `/examples/${file}`);
    // Only #content is left in the page, so every tool converts the same thing.
    const words = await page.evaluate(() => {
      const content = document.querySelector('#content');
      const found = [...new Set((content.innerText || '').split(/\s+/).filter((w) => /^[A-Za-z]{4,}$/.test(w)))];
      document.body.replaceChildren(content);
      return found;
    });
    let bytes;
    let ms;
    if (id === 'chrome') {
      const start = performance.now();
      bytes = await page.pdf({ format: 'A4', margin: { top: '0.5in', bottom: '0.5in', left: '0.5in', right: '0.5in' }, printBackground: true });
      ms = performance.now() - start;
    } else {
      const made = await page.evaluate(inPage(tool));
      bytes = Buffer.from(made.b64, 'base64');
      ms = made.ms;
    }
    if (out) fs.writeFileSync(path.join(out, `${file.replace('.html', '')}.${id}.pdf`), bytes);
    result[id] = await measure(bytes, words, ms);
    await page.context().close();
  }
  rows.push([file, result]);
  console.log(file, Object.entries(result).map(([id, r]) => `${id} ${Math.round(r.ms)}ms`).join(', '));
}
await browser.close();

const pct = (x) => `${Math.round(x * 100)}%`;
const kb = (x) => (x >= 1024 ? `${(x / 1024).toFixed(1)} MB` : `${Math.round(x)} KB`);
const ms = (x) => `${Math.round(x)} ms`;
const ids = Object.keys(TOOLS);
const sum = (tool, key) => rows.reduce((n, [, r]) => n + r[tool][key], 0);
const avg = (tool, key) => sum(tool, key) / rows.length;
const header = (first) => [`| ${first} | ${ids.map((id) => TOOLS[id].name).join(' | ')} |`, `|---|${ids.map(() => '---').join('|')}|`];
const line = (label, value) => `| ${label} | ${ids.map(value).join(' | ')} |`;
const table = (title, key, fmt) => [
  `### ${title}`,
  '',
  ...header('Document'),
  ...rows.map(([file, r]) => line(file.replace('.html', ''), (id) => fmt(r[id][key]))),
  '',
];

const measured = [
  `The nine [example documents](../examples/), each made by this package (${ownVersion}), by`,
  ids.filter((id) => TOOLS[id].link).map((id) => `[${TOOLS[id].name.replace(/`/g, '')}](${TOOLS[id].link}) ${TOOLS[id].version}`).join(', '),
  `and by Chrome's own print-to-PDF (\`page.pdf()\`, which Puppeteer, Playwright and Gotenberg use), Chromium ${chromeVersion}.`,
  'Every tool got the same element on A4, with 36 pt margins where it has that option, and its default settings otherwise.',
  '',
  ...header(''),
  line('Words you can select and search', (id) => pct(avg(id, 'text'))),
  line('Text drawn as letters, not as a picture', (id) => pct(avg(id, 'letters'))),
  line(`Size of the ${rows.length} PDFs together`, (id) => kb(sum(id, 'kb'))),
  line('Average time for one', (id) => ms(avg(id, 'ms'))),
  '',
  `Measured on ${new Date().toISOString().slice(0, 10)}, ${os.platform()} ${os.arch()}, Node ${process.version}, one run each. Times are inside`,
  'the page; Chrome\'s is the `page.pdf()` call alone, without starting a browser or loading the page.',
  'Run it yourself with `npm run compare`: the numbers depend on the machine.',
];

const doc = fs.readFileSync(path.join(root, 'scripts', 'comparison.template.md'), 'utf8')
  .replace('<!-- measured -->', () => measured.join('\n'))
  .replace('<!-- per document -->', () => [
    ...table('Words you can select', 'text', pct),
    ...table('Text drawn as letters', 'letters', pct),
    ...table('Pages', 'pages', String),
    ...table('File size', 'kb', kb),
    ...table('Time', 'ms', ms),
  ].join('\n').trimEnd());
fs.writeFileSync(path.join(root, 'docs', 'comparison.md'), doc);
console.log('wrote docs/comparison.md');
