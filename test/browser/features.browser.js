/**
 * The paged-document features, each on a page built for it, and the browser -> server path:
 * a layout extracted in Chromium and rendered in plain Node must give the same PDF as generatePdf.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openPage, runInPage, inspectPdf, allText, fontsOf, EXAMPLES } from './harness.js';
import { renderLayout } from '../../dist/server.js';

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

/** A page with `body` inside #doc, fixed at 800px wide so the page arithmetic is predictable. */
const doc = (body, { title = 'Feature test', css = '' } = {}) => `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><title>${title}</title>
<style>
  body { margin: 0; font: 16px/1.5 Helvetica, Arial, sans-serif; color: #111; }
  #doc { width: 800px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #999; padding: 6px 8px; text-align: left; }
  th { background: #e8ecf4; }
  ${css}
</style></head><body><div id="doc">${body}</div></body></html>`;

async function pdfOf(html, config = {}) {
  const page = await openPage(browser, '/feature.html', { html });
  const result = await runInPage(page, (lib, cfg) => lib.generatePdf('#doc', { logWarnings: false, render: false, ...cfg }), config);
  await page.context().close();
  return { result, pdf: await inspectPdf(result.bytes) };
}

test('a long table repeats its header on every page it continues on', async () => {
  const rows = Array.from({ length: 140 }, (_, i) => `<tr><td>Item ${i + 1}</td><td>${(i + 1) * 3}.00</td></tr>`).join('');
  const html = doc(`<h1>Ledger</h1><table><thead><tr><th>Description</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table>`);
  const { pdf } = await pdfOf(html);
  assert.ok(pdf.pages.length >= 3, `expected several pages, got ${pdf.pages.length}`);
  for (const [i, p] of pdf.pages.entries()) {
    const headers = p.items.filter((it) => it.str.includes('Description'));
    assert.equal(headers.length, 1, `page ${i + 1} has the header once`);
    // The header is the first row of the page: nothing of the table above it.
    const rowsOnPage = p.items.filter((it) => /^Item \d+$/.test(it.str));
    assert.ok(rowsOnPage.every((r) => r.y < headers[0].y), `page ${i + 1}: rows sit below the header`);
  }
  // Every row exactly once across the document.
  const all = pdf.pages.flatMap((p) => p.items.map((it) => it.str)).filter((s) => /^Item \d+$/.test(s));
  assert.equal(all.length, 140);
  assert.equal(new Set(all).size, 140);
});

test('repeatTableHeaders: false prints the header only once', async () => {
  const rows = Array.from({ length: 140 }, (_, i) => `<tr><td>Item ${i + 1}</td><td>1</td></tr>`).join('');
  const html = doc(`<table><thead><tr><th>Description</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table>`);
  const { pdf } = await pdfOf(html, { page: { repeatTableHeaders: false } });
  const count = pdf.pages.flatMap((p) => p.items).filter((it) => it.str.includes('Description')).length;
  assert.equal(count, 1);
});

test('break-before: page starts each section on a new page', async () => {
  const sections = ['Alpha', 'Bravo', 'Charlie'].map(
    (name, i) => `<section style="${i ? 'break-before: page' : ''}"><h2>Section ${name}</h2><p>Short text.</p></section>`,
  );
  const { pdf } = await pdfOf(doc(sections.join('')));
  assert.equal(pdf.pages.length, 3);
  assert.match(pdf.pages[0].text, /Section Alpha/);
  assert.match(pdf.pages[1].text, /Section Bravo/);
  assert.match(pdf.pages[2].text, /Section Charlie/);
});

test('data-pdf-break="after" and the legacy page-break-after also force a page', async () => {
  const html = doc(`<p data-pdf-break="after">One</p><p style="page-break-after: always">Two</p><p>Three</p>`);
  const { pdf } = await pdfOf(html);
  assert.deepEqual(
    pdf.pages.map((p) => p.text.trim()),
    ['One', 'Two', 'Three'],
  );
});

// At 800px wide on A4 with 36pt margins, a page holds about 1177px of the document.
const nearBottom = (gap) =>
  doc(`<div style="height:${gap}px;background:#f4f4f4"></div><h2 style="margin:0">Closing heading</h2><p style="margin:0">The paragraph under the heading.</p><p>More.</p>`);

test('a heading at the foot of a page moves to the next page with its paragraph', async () => {
  const { pdf } = await pdfOf(nearBottom(1135));
  const headingPage = pdf.pages.findIndex((p) => p.text.includes('Closing heading'));
  const paraPage = pdf.pages.findIndex((p) => p.text.includes('The paragraph under the heading.'));
  assert.equal(headingPage, paraPage, 'heading and its first line share a page');
  assert.equal(headingPage, 1);
});

test('keepHeadingsWithNext: false lets the heading stay at the foot of the page', async () => {
  const { pdf } = await pdfOf(nearBottom(1135), { page: { keepHeadingsWithNext: false } });
  const headingPage = pdf.pages.findIndex((p) => p.text.includes('Closing heading'));
  const paraPage = pdf.pages.findIndex((p) => p.text.includes('The paragraph under the heading.'));
  assert.equal(headingPage, 0);
  assert.equal(paraPage, 1);
});

test('footer and header: page numbers on every page, inside the margins', async () => {
  const paras = Array.from({ length: 90 }, (_, i) => `<p>Paragraph ${i + 1} with enough words to take a line.</p>`).join('');
  const { pdf } = await pdfOf(doc(paras, { title: 'Quarterly report' }), {
    page: {
      header: { left: '{title}', right: 'Confidential' },
      footer: 'Page {page} of {pages}',
    },
  });
  const n = pdf.pages.length;
  assert.ok(n >= 3);
  pdf.pages.forEach((p, i) => {
    const footer = p.items.find((it) => it.str === `Page ${i + 1} of ${n}`);
    assert.ok(footer, `page ${i + 1} has its footer`);
    assert.ok(footer.y < 36, 'footer sits in the bottom margin');
    const header = p.items.find((it) => it.str === 'Quarterly report');
    assert.ok(header && header.y > p.height - 36, 'header sits in the top margin');
    const right = p.items.find((it) => it.str === 'Confidential');
    assert.ok(right && right.x > p.width / 2, 'right-aligned header text is on the right');
  });
});

test('metadata: title from <title>, language from <html lang>, author from config', async () => {
  const { pdf } = await pdfOf(doc('<p>Hello</p>', { title: 'Invoice 1042' }), {
    metadata: { author: 'Northwind Ltd', subject: 'Invoice', keywords: ['invoice', 'billing'] },
  });
  assert.equal(pdf.info.Title, 'Invoice 1042');
  assert.equal(pdf.info.Author, 'Northwind Ltd');
  assert.equal(pdf.info.Subject, 'Invoice');
  assert.equal(pdf.info.Producer, '@kaisarsofi/html-to-pdf');
  assert.equal(pdf.info.Language, 'en-GB');
});

test('outline: headings become nested bookmarks that open the right page', async () => {
  const body = [
    '<h1>Annual report</h1><p>Intro.</p>',
    '<h2>Revenue</h2><p>Text.</p>',
    '<h2 style="break-before: page">Costs</h2><p>Text.</p>',
    '<h3>Staff</h3><p>Text.</p>',
    '<h1 style="break-before: page">Appendix</h1><p>Text.</p>',
  ].join('');
  const { pdf } = await pdfOf(doc(body));
  assert.deepEqual(
    pdf.outline.map((o) => [o.title, o.page, o.items.map((c) => [c.title, c.page, c.items.map((g) => g.title)])]),
    [
      ['Annual report', 1, [['Revenue', 1, []], ['Costs', 2, ['Staff']]]],
      ['Appendix', 3, []],
    ],
  );
});

test('outline: false writes no bookmarks', async () => {
  const { pdf } = await pdfOf(doc('<h1>One</h1><h2>Two</h2>'), { outline: false });
  assert.deepEqual(pdf.outline, []);
});

test('a link to #id jumps to the page that element is on', async () => {
  const body = `<p><a href="#terms">See the terms</a></p>
    <section id="terms" style="break-before: page"><h2>Terms</h2></section>
    <p><a href="https://example.com/x">External</a></p>`;
  const { pdf } = await pdfOf(doc(body));
  const internal = pdf.pages[0].annotations.find((a) => a.destPage !== null);
  assert.ok(internal, 'page 1 has an internal link');
  assert.equal(internal.destPage, 2);
  const external = pdf.pages.flatMap((p) => p.annotations).find((a) => a.url);
  assert.equal(external.url, 'https://example.com/x');
});

test('no duplicate invisible text at page edges', async () => {
  const paras = Array.from({ length: 120 }, (_, i) => `<p style="margin:0">Line number ${i + 1}</p>`).join('');
  const { pdf } = await pdfOf(doc(paras));
  const lines = pdf.pages.flatMap((p) => p.items.map((it) => it.str)).filter((s) => /^Line number \d+$/.test(s));
  assert.equal(lines.length, 120, 'each line appears exactly once');
});

// ---- browser -> server ------------------------------------------------------------------------

for (const file of EXAMPLES) {
  test(`${file}: extractLayout in the browser + renderLayout in Node = generatePdf`, async () => {
    const page = await openPage(browser, `/examples/${file}`);
    const { direct, layoutJson } = await runInPage(page, async (lib) => {
      const cfg = { logWarnings: false, page: { footer: 'Page {page} of {pages}' } };
      const direct = await lib.generatePdf('#content', cfg);
      const layout = await lib.extractLayout('#content', cfg);
      return { direct, layoutJson: JSON.stringify(layout) };
    });
    await page.context().close();

    const viaServer = await renderLayout(layoutJson);
    assert.equal(viaServer.pageCount, direct.pageCount, 'same number of pages');
    const [a, b] = await Promise.all([inspectPdf(direct.bytes), inspectPdf(viaServer.bytes)]);
    assert.equal(allText(b), allText(a), 'same text on the same pages');
    for (let i = 0; i < a.pages.length; i++) {
      assert.equal(b.pages[i].annotations.length, a.pages[i].annotations.length, `page ${i + 1}: same links`);
    }
    // Images survive the trip: the server PDF is not much smaller than the browser one.
    assert.ok(viaServer.bytes.length > direct.bytes.length * 0.8, 'images and fonts made it across');
  });
}

test('the server overrides what the client asked for', async () => {
  const page = await openPage(browser, '/feature.html', { html: doc('<p>Body text</p>') });
  const json = await runInPage(page, async (lib) =>
    JSON.stringify(await lib.extractLayout('#doc', { render: false, page: { footer: 'client footer' } })),
  );
  await page.context().close();
  const result = await renderLayout(json, { config: { page: { footer: 'Issued by the server' } } });
  const pdf = await inspectPdf(result.bytes);
  assert.match(pdf.pages[0].text, /Issued by the server/);
  assert.doesNotMatch(pdf.pages[0].text, /client footer/);
});

// ---- headless adapter: a server-started PDF from a Playwright page -----------------------------

test('pdfFromPage: Playwright page -> PDF written in Node, same as generatePdf', async () => {
  const { pdfFromPage } = await import('../../dist/headless/index.js');
  const rows = Array.from({ length: 60 }, (_, i) => `<tr><td>Row ${i + 1}</td><td>${i}</td></tr>`).join('');
  const html = doc(`<h1>Nightly report</h1><table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody>${rows}</tbody></table>`, {
    title: 'Nightly',
  });
  const config = { render: false, page: { footer: 'Page {page} of {pages}' } };

  const page = await browser.newPage();
  const viaAdapter = await pdfFromPage(page, { html, selector: '#doc', config });
  await page.close();
  const { result: direct } = await pdfOf(html, config);

  assert.equal(viaAdapter.pageCount, direct.pageCount);
  const [a, b] = await Promise.all([inspectPdf(direct.bytes), inspectPdf(viaAdapter.bytes)]);
  assert.equal(allText(b), allText(a));
  assert.equal(b.info.Title, 'Nightly');
});

test('text inside a CSS transform is in the PDF exactly once', async () => {
  const paras = Array.from({ length: 80 }, (_, i) => `<p style="margin:0">Filler line ${i + 1}</p>`).join('');
  const html = doc(`<div style="transform: rotate(-3deg)"><p>Rotated sentence here</p></div>${paras}<div style="transform: translateX(20px)"><p>Shifted sentence here</p></div>`);
  const { pdf } = await pdfOf(html);
  const text = pdf.pages.map((p) => p.items.map((it) => it.str).join(' ')).join(' ');
  assert.equal(text.match(/Rotated sentence here/g)?.length, 1);
  assert.equal(text.match(/Shifted sentence here/g)?.length, 1);
});

// ---- widows and orphans ------------------------------------------------------------------------
// The page holds about 1177px of an 800px-wide document; each paragraph line here is 24px.
const lines = (n) =>
  `<p style="margin:0;line-height:24px">${Array.from({ length: n }, (_, i) => `Line${i + 1} of the paragraph`).join('<br>')}</p>`;
const pageOf = (pdf, text) => pdf.pages.findIndex((p) => p.items.some((it) => it.str.includes(text)));

test('orphans: a paragraph never leaves just its first line at the foot of a page', async () => {
  const html = doc(`<div style="height:1147px"></div>${lines(6)}`);
  const { pdf } = await pdfOf(html);
  assert.equal(pageOf(pdf, 'Line1 of'), 1, 'the first line moved to page 2 with the rest');
  const off = await pdfOf(html, { page: { orphans: 1 } });
  assert.equal(pageOf(off.pdf, 'Line1 of'), 0, 'with orphans: 1 it stays on page 1');
});

test('widows: a paragraph never carries just its last line to a new page', async () => {
  const html = doc(`<div style="height:1050px"></div>${lines(6)}`);
  const off = await pdfOf(html, { page: { widows: 1 } });
  assert.equal(pageOf(off.pdf, 'Line5 of'), 0, 'setup: without the rule only line 6 moves');
  assert.equal(pageOf(off.pdf, 'Line6 of'), 1);
  const { pdf } = await pdfOf(html);
  assert.equal(pageOf(pdf, 'Line5 of'), 1, 'line 5 moves too, so two lines start page 2');
  assert.equal(pageOf(pdf, 'Line4 of'), 0);
});

test('@page size and margin are used when the config does not set them', async () => {
  const css = '@media print { @page { size: A4 landscape; margin: 20mm; } }';
  const html = doc(`<p>Landscape body</p>`, { css });
  const { pdf } = await pdfOf(html, { page: { footer: 'F' } });
  assert.ok(Math.abs(pdf.pages[0].width - 841.89) < 0.1, `landscape width, got ${pdf.pages[0].width}`);
  const body = pdf.pages[0].items.find((it) => it.str === 'Landscape body');
  assert.ok(Math.abs(body.x - 56.69) < 1, `20mm left margin, got x=${body.x}`);

  const explicit = await pdfOf(html, { page: { size: 'LETTER' } });
  assert.equal(Math.round(explicit.pdf.pages[0].width), 612, 'config wins over @page');
  const off = await pdfOf(html, { page: { cssPageRule: false } });
  assert.ok(Math.abs(off.pdf.pages[0].width - 595.28) < 0.1, 'cssPageRule: false ignores it');
});

test('previewPageBreaks marks the same breaks generatePdf makes, and removes cleanly', async () => {
  const rows = Array.from({ length: 140 }, (_, i) => `<tr><td>Item ${i + 1}</td><td>1</td></tr>`).join('');
  const html = doc(`<h1>Ledger</h1><table><thead><tr><th>Description</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table>`);
  const page = await openPage(browser, '/feature.html', { html });
  const out = await runInPage(page, async (lib) => {
    const pdf = await lib.generatePdf('#doc', { render: false, logWarnings: false });
    const preview = await lib.previewPageBreaks('#doc');
    const labels = [...document.querySelectorAll('[data-html-to-pdf-preview] span')].map((s) => s.textContent);
    preview.remove();
    return { pdfPages: pdf.pageCount, previewPages: preview.pageCount, labels, left: document.querySelectorAll('[data-html-to-pdf-preview]').length };
  });
  await page.context().close();
  assert.equal(out.previewPages, out.pdfPages);
  assert.equal(out.labels.length, out.pdfPages);
  assert.equal(out.labels[1], 'Page 2 (table header repeats)');
  assert.equal(out.left, 0, 'overlay removed');
});

test('React: usePdf and <PdfButton> build PDFs; the button leaves itself out', async () => {
  const { execFileSync } = await import('node:child_process');
  execFileSync(process.execPath, ['scripts/build-browser-bundle.mjs', 'test/browser/.cache/react-app.js', 'test/browser/fixtures/react-app.js'], { stdio: 'ignore' });
  const page = await openPage(browser, '/react.html', {
    html: '<!doctype html><html><head><title>R</title></head><body><div id="root"></div><script type="module" src="/test/browser/.cache/react-app.js"></script></body></html>',
  });
  await page.waitForSelector('#report h1');
  await page.click('#gen');
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('done|hook:1'));
  const status = await page.textContent('#status');
  assert.match(status, /^done\|hook:1:\d+$/);

  // The button downloads; capture the file and check the button is not in it.
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('button[data-pdf-hide]')]);
  const bytes = new Uint8Array(await (await import('node:fs/promises')).readFile(await download.path()));
  const pdf = await inspectPdf(bytes);
  assert.match(pdf.pages[0].text, /React report/);
  assert.doesNotMatch(pdf.pages[0].text, /\bSave\b/, 'the PdfButton is not in its own PDF');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('button:1'));
  await page.context().close();
});

test('a variable WOFF2 font (Fontsource, Google Fonts, next/font) is embedded at each weight used', async () => {
  const css = `@font-face { font-family: "InterVar"; font-weight: 100 900; font-style: normal;
      src: url(/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2) format("woff2-variations"); }
    #doc p { font-family: "InterVar", sans-serif; font-size: 32px; margin: 0 0 8px; }`;
  const html = doc('<p id="w3" style="font-weight:300">Hamburgefonstiv</p><p id="w6" style="font-weight:600">Hamburgefonstiv</p><p id="w8" style="font-weight:800">Hamburgefonstiv</p>', { css });
  const page = await openPage(browser, '/feature.html', { html });
  const css3 = await page.evaluate(() => ['#w3', '#w6', '#w8'].map((s) => { const r = document.createRange(); r.selectNodeContents(document.querySelector(s)); return r.getBoundingClientRect().width; }));
  const out = await runInPage(page, async (lib) => {
    const warnings = [];
    const r = await lib.generatePdf('#doc', { render: false, logWarnings: false, onWarning: (w) => warnings.push(String(w.message ?? w)) });
    return { bytes: r.bytes, warnings: [...warnings, ...(r.warnings ?? []).map(String)] };
  });
  await page.context().close();
  assert.deepEqual(out.warnings, []);
  const fonts = await fontsOf(out.bytes);
  assert.equal(fonts.filter((f) => /Inter/.test(f)).length, 3, `one embedded Inter per weight: ${fonts}`);
  assert.ok(!fonts.some((f) => /Helvetica/.test(f)), `no standard-font stand-in: ${fonts}`);
  // Each weight is as wide in the PDF as the browser drew it.
  const pdf = await inspectPdf(out.bytes);
  const widths = pdf.pages[0].items.map((it) => it.width);
  const scale = widths[0] / css3[0];
  widths.forEach((w, i) => assert.ok(Math.abs(w / scale - css3[i]) < css3[i] * 0.01, `weight ${i}: ${w / scale} vs ${css3[i]}`));
  assert.ok(css3[2] > css3[0] * 1.05, 'the weights really differ');
});
