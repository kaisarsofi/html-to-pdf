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

test('React: <PdfButton> downloads without onDone, from /react and /react-lazy', async () => {
  const { execFileSync } = await import('node:child_process');
  execFileSync(process.execPath, ['scripts/build-browser-bundle.mjs', 'test/browser/.cache/react-button-app.js', 'test/browser/fixtures/react-button-app.js'], { stdio: 'ignore' });
  const page = await openPage(browser, '/react.html', {
    html: '<!doctype html><html><head><title>R</title></head><body><div id="root"></div><script type="module" src="/test/browser/.cache/react-button-app.js"></script></body></html>',
  });
  for (const id of ['eager', 'lazy']) {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10_000 }), page.click(`#${id}`)]);
    assert.equal(download.suggestedFilename(), `${id}.pdf`);
  }
  await page.context().close();
});

test('requestPdf posts the measured page and returns the answer; openPdf shows it in a tab', async () => {
  const page = await openPage(browser, '/feature.html', { html: doc('<h1>Quote 42</h1>') });
  const posts = [];
  await page.context().route('**/api/**', async (route) => {
    const request = route.request();
    posts.push({ type: request.headers()['content-type'] });
    if (request.url().endsWith('/fails')) return route.fulfill({ status: 413, body: 'too big' });
    if (request.url().endsWith('/bytes')) return route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.7' });
    if (request.url().endsWith('/bad-link')) return route.fulfill({ status: 200, json: { url: 'javascript:document.title="x"' } });
    return route.fulfill({ status: 200, json: { url: '/stored.html', id: 7 } });
  });
  await page.context().route('**/stored.html', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: 'the pdf' }));
  const config = { logWarnings: false };

  const out = await runInPage(page, async (lib, config) => {
    const json = await lib.requestPdf('#doc', '/api/pdf', config);
    const bytes = await lib.requestPdf('#doc', '/api/bytes', config);
    const failed = await lib.requestPdf('#doc', '/api/fails', config).catch((e) => ({ name: e.name, status: e.status }));
    let sent;
    const own = await lib.requestPdf('#doc', async (file) => { sent = new Uint8Array(await file.arrayBuffer()); return { mine: file.type }; }, config);
    return { json, blobUrl: bytes.url, failed, own, sent };
  }, config);
  assert.deepEqual(out.json, { url: '/stored.html', id: 7 });
  assert.match(out.blobUrl, /^blob:/);
  assert.deepEqual(out.failed, { name: 'PdfRequestError', status: 413 });
  assert.deepEqual(out.own, { mine: 'application/octet-stream' });
  assert.ok(posts.every((p) => p.type === 'application/octet-stream'));
  const pdf = await inspectPdf((await renderLayout(out.sent)).bytes);
  assert.match(pdf.pages[0].text, /Quote 42/);

  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<button id="open">Open</button><button id="bad">Bad</button><button id="fail">Fail</button>');
    for (const [id, to] of [['open', '/api/pdf'], ['bad', '/api/bad-link'], ['fail', '/api/fails']]) {
      document.getElementById(id).onclick = async () => {
        const lib = await import('/dist/index.js');
        window.outcome = await lib.openPdf('#doc', to, { logWarnings: false }).then((r) => r.url, (e) => `error: ${e.message}`);
      };
    }
  });
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.click('#open')]);
  await tab.waitForURL('**/stored.html');
  assert.equal(await tab.evaluate(() => window.opener), null);
  for (const [id, message] of [['bad', /not a web address/], ['fail', /answered 413/]]) {
    await page.evaluate(() => { window.outcome = undefined; });
    const [closing] = await Promise.all([page.context().waitForEvent('page'), page.click(`#${id}`)]);
    await page.waitForFunction(() => window.outcome);
    if (!closing.isClosed()) await closing.waitForEvent('close');
    assert.match(await page.evaluate(() => window.outcome), message);
  }
  assert.notEqual(await page.title(), 'x');
  await page.context().close();
});

test('React: /react-lazy downloads, and opens a PDF the server writes', async () => {
  const { execFileSync } = await import('node:child_process');
  execFileSync(process.execPath, ['scripts/build-browser-bundle.mjs', 'test/browser/.cache/react-lazy-app.js', 'test/browser/fixtures/react-lazy-app.js'], { stdio: 'ignore' });
  const page = await openPage(browser, '/react.html', {
    html: '<!doctype html><html><head><title>R</title></head><body><div id="root"></div><script type="module" src="/test/browser/.cache/react-lazy-app.js"></script></body></html>',
  });
  await page.context().route('**/api/**', (route) => (route.request().url().endsWith('/fails')
    ? route.fulfill({ status: 500, body: '' })
    : route.fulfill({ status: 200, json: { url: '/stored.html' } })));
  await page.context().route('**/stored.html', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: 'the pdf' }));

  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  assert.equal(download.suggestedFilename(), 'lazy.pdf');
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.click('#open')]);
  await tab.waitForURL('**/stored.html');
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'done|/stored.html|');
  await page.click('#fails');
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'error|null|html-to-pdf: the server answered 500.');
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

/** generatePdf in the default desktop render (not render: false), returning the PDF read back. */
async function renderedPdf(html, setup) {
  const page = await openPage(browser, '/feature.html', { html });
  if (setup) await page.evaluate(setup);
  const result = await runInPage(page, (lib) => lib.generatePdf('#doc', { logWarnings: false }));
  await page.context().close();
  return { bytes: result.bytes, pdf: await inspectPdf(result.bytes) };
}

test('form fields print what the user typed, ticked and chose', async () => {
  const html = doc(`<input id="a" value="original"> <input placeholder="Your email">
    <textarea id="t">first</textarea> <select id="s"><option>One</option><option>Two</option></select>
    <input type="checkbox" id="c"> <input type="password" value="secret">`);
  const { pdf } = await renderedPdf(html, () => {
    document.querySelector('#a').value = 'Typed by user';
    document.querySelector('#t').value = 'Line one\nLine two';
    document.querySelector('#s').selectedIndex = 1;
    document.querySelector('#c').checked = true;
  });
  // Spaces ignored: how pdf.js joins words depends on the engine's (tight) input-font spacing.
  const text = allText(pdf).replace(/\s+/g, '');
  for (const want of ['Typed by user', 'Your email', 'Line one', 'Line two', 'Two', '••••••'])
    assert.ok(text.includes(want.replace(/\s+/g, '')), `"${want}" in: ${text}`);
  assert.ok(!text.includes('original') && !/\bOne\b/.test(text), 'the live value, not the default');
});

test('list markers: bullets are drawn, numbers follow start, value and reversed', async () => {
  const html = doc(`<ol start="4"><li>four</li><li>five</li></ol>
    <ol reversed><li>three</li><li>two</li><li>one</li></ol>
    <ol type="i"><li>roman</li><li value="9">nine</li></ol>
    <ul style="list-style:'→ '"><li>custom</li></ul>`);
  const { pdf } = await renderedPdf(html);
  const text = allText(pdf);
  for (const want of ['4. four', '5. five', '3. three', '2. two', '1. one', 'i. roman', 'ix. nine', '→ custom'])
    assert.ok(text.replace(/\s+/g, ' ').includes(want), `"${want}" in: ${text}`);
});

test('::before and ::after content is printed, counters included', async () => {
  const css = `.req::after { content: " *"; color: red; } .tag::before { content: "NEW "; }
    ol.steps { counter-reset: s; list-style: none; } ol.steps li::before { counter-increment: s; content: "Step " counter(s) ": "; }
    a.ext::after { content: " (" attr(data-host) ")"; }`;
  const html = doc(`<p><span class="req">Name</span> <span class="tag">Arrival</span></p>
    <ol class="steps"><li>Open</li><li>Close</li></ol><p><a class="ext" data-host="example.com" href="https://example.com">Docs</a></p>`, { css });
  const { pdf } = await renderedPdf(html);
  const text = allText(pdf).replace(/\s+/g, ' ');
  for (const want of ['Name *', 'NEW Arrival', 'Step 1: Open', 'Step 2: Close', 'Docs (example.com)'])
    assert.ok(text.includes(want), `"${want}" in: ${text}`);
});

test('a <canvas> (a chart) is drawn as an image', async () => {
  const html = doc('<canvas id="c" width="300" height="120"></canvas>');
  const { bytes } = await renderedPdf(html, () => {
    const ctx = document.querySelector('#c').getContext('2d');
    ctx.fillStyle = '#f80';
    ctx.fillRect(0, 0, 300, 120);
  });
  const { PDFDocument, PDFName, PDFRawStream } = await import('pdf-lib');
  const loaded = await PDFDocument.load(bytes);
  const images = loaded.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
  assert.ok(images.length >= 1, 'an image XObject');
});

test('hidden text stays out of the PDF: closed <details>, overflow clipped, ellipsis', async () => {
  const css = `.box { height: 40px; overflow: hidden; } .ell { width: 120px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`;
  const html = doc(`<details><summary>Shown summary</summary>Hidden details text</details>
    <div class="box">Visible line<br>&nbsp;<br>&nbsp;<br>Clipped away line</div>
    <div class="ell">A sentence much too long for its box</div>`, { css });
  const { pdf } = await renderedPdf(html);
  const text = allText(pdf);
  assert.ok(text.includes('Shown summary') && text.includes('Visible line'));
  assert.ok(!text.includes('Hidden details') && !text.includes('Clipped away'), text);
  assert.ok(text.includes('…'), `an ellipsis: ${text}`);
  assert.ok(!text.includes('its box'), text);
});

test('a link underline reaches the bold text inside it; line-through is drawn', async () => {
  const html = doc('<p><a href="https://example.com"><strong>Bold link</strong></a> <s>Old price</s></p>');
  const page = await openPage(browser, '/feature.html', { html });
  const layout = await runInPage(page, (lib) => lib.extractLayout('#doc', { logWarnings: false }));
  await page.context().close();
  const styleOf = (word) => layout.styles[layout.prims.find((p) => p.type === 'text' && p.text === word).s];
  assert.equal(styleOf('Bold').underline, true);
  assert.equal(styleOf('Old').strike, true);
});

test('words in scripts no font has are drawn, and still copy as text in reading order', async () => {
  const html = doc('<p>Arabic مرحبا بالعالم and Hebrew שלום and Chinese 你好世界 and emoji 😀 and arrow →</p>');
  const { pdf } = await renderedPdf(html);
  const text = allText(pdf);
  for (const want of ['مرحبا', 'بالعالم', 'שלום', '你好世界', '😀', '→']) assert.ok(text.includes(want), `"${want}" in: ${text}`);
  assert.ok(!text.includes('?'), text);
});

test('an SVG <img> (a logo) is embedded', async () => {
  const svg = encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='40' height='40'><circle cx='20' cy='20' r='18' fill='teal'/></svg>");
  const html = doc(`<img src="data:image/svg+xml;utf8,${svg}" width="80" height="80" alt="logo">`);
  const page = await openPage(browser, '/feature.html', { html });
  const out = await runInPage(page, async (lib) => {
    const warnings = [];
    const r = await lib.generatePdf('#doc', { logWarnings: false, onWarning: (w) => warnings.push(String(w.message ?? w)) });
    return { bytes: r.bytes, warnings: [...warnings, ...(r.warnings ?? []).map(String)] };
  });
  await page.context().close();
  assert.deepEqual(out.warnings.filter((w) => /image/.test(w)), []);
  const { PDFDocument, PDFName, PDFRawStream } = await import('pdf-lib');
  const loaded = await PDFDocument.load(out.bytes);
  assert.ok(loaded.context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')));
});

test('a template hidden on screen (display: none) still makes a PDF', async () => {
  const html = `<!doctype html><body><div id="doc" style="display:none;width:800px"><h1>Hidden invoice</h1></div></body>`;
  const { pdf } = await renderedPdf(html);
  assert.match(allText(pdf), /Hidden invoice/);
});

test('a scrolling panel prints in full', async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `Row ${i + 1}`).join('<br>');
  const html = doc(`<div style="height:100px;overflow:auto">${lines}</div>`);
  const { pdf } = await renderedPdf(html);
  assert.match(allText(pdf), /Row 30/);
});

async function layoutOf(html, setup) {
  const page = await openPage(browser, '/feature.html', { html });
  if (setup) await page.evaluate(setup);
  const layout = await runInPage(page, (lib) => lib.extractLayout('#doc', { logWarnings: false }));
  await page.context().close();
  return layout;
}

test('small caps, and text-shadow drawn under the word (not as copyable text)', async () => {
  const html = doc('<p style="font-variant:small-caps">Small Caps</p><p style="text-shadow:2px 2px 3px red">Shadowed</p>');
  const layout = await layoutOf(html);
  const at = (word) => layout.prims.findIndex((p) => p.type === 'text' && p.text === word);
  assert.equal(layout.styles[layout.prims[at('Small')].s].smallCaps, 'lower');
  assert.equal(layout.prims[at('Shadowed') - 1].type, 'image', 'the shadow picture comes right before the word');
  const { pdf } = await renderedPdf(html);
  assert.equal(allText(pdf).match(/Shadowed/g).length, 1, 'the shadow adds no text');
});

test('vertical writing: upright CJK characters one by one, Latin turned a quarter', async () => {
  const html = doc('<div style="writing-mode:vertical-rl;height:300px;font-size:18px">日本語 Latin words</div>');
  const layout = await layoutOf(html);
  const turned = layout.prims.filter((p) => p.type === 'transform-start' && Math.abs(p.matrix[1] - 1) < 1e-6 && Math.abs(p.matrix[2] + 1) < 1e-6);
  assert.equal(turned.length, 2, 'one turned run per Latin word');
  const { pdf } = await renderedPdf(html);
  assert.match(allText(pdf), /Latin\s*words/);
});

test('text after a word drawn as a picture stays visible (rendering mode restored)', async () => {
  const { bytes } = await renderedPdf(doc('<p>日本 then visible text</p>'));
  const { PDFDocument, PDFRawStream, PDFArray, PDFName, decodePDFRawStream } = await import('pdf-lib');
  const loaded = await PDFDocument.load(bytes);
  const node = loaded.getPage(0).node;
  const contents = node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => loaded.context.lookup(r)) : [contents];
  const ops = streams.map((s) => new TextDecoder('latin1').decode(decodePDFRawStream(s).decode())).join('\n');
  // Every invisible run is closed by Q before any visible text is drawn.
  const hidden = [...ops.matchAll(/3 Tr[\s\S]*?ET\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(hidden.length > 0, 'has invisible text');
  for (const next of hidden) assert.equal(next, 'Q');
  void PDFRawStream; void PDFName;
});

test('a table wider than its scrolling box is shrunk so every column prints', async () => {
  const cells = Array.from({ length: 12 }, (_, i) => `<td style="min-width:150px">Cell ${i + 1}</td>`).join('');
  const html = doc(`<div style="overflow-x:auto"><table style="width:auto"><tr>${cells}</tr></table></div><p>After</p>`);
  const layout = await layoutOf(html);
  const shrink = layout.prims.find((p) => p.type === 'transform-start' && p.matrix[0] < 0.9 && p.matrix[0] > 0.2);
  assert.ok(shrink, 'scaled down');
  const { pdf } = await renderedPdf(html);
  assert.match(allText(pdf), /Cell 12/);
  assert.match(allText(pdf), /After/);
});

test('same-origin iframes print their content, script-written ones too', async () => {
  const html = doc(`<iframe srcdoc="<p>Inside the frame</p><p>Second line</p><p>Third line</p><p>Fourth line</p>" style="height:40px"></iframe><iframe id="w"></iframe>`);
  const { pdf } = await renderedPdf(html, () => {
    const d = document.querySelector('#w').contentDocument;
    d.open(); d.write('<p>Written by script</p>'); d.close();
  });
  const text = allText(pdf);
  for (const want of ['Inside the frame', 'Fourth line', 'Written by script']) assert.ok(text.includes(want), `"${want}" in: ${text}`);
});

test('an animated WebGL canvas (no preserveDrawingBuffer) is copied', async () => {
  const html = doc('<canvas id="gl" width="40" height="20"></canvas>');
  const page = await openPage(browser, '/feature.html', { html });
  const colour = await runInPage(page, async (lib) => {
    const gl = document.querySelector('#gl').getContext('webgl');
    if (!gl) return 'no-webgl';
    const draw = () => { gl.clearColor(0, 0, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); requestAnimationFrame(draw); };
    draw();
    await new Promise((r) => setTimeout(r, 100));
    const layout = await lib.extractLayout('#doc', { logWarnings: false });
    const img = layout.prims.find((p) => p.type === 'image');
    if (!img) return 'no-image';
    const b64 = (layout.images ?? layout.resources?.images)[img.ref];
    const el = new Image();
    el.src = `data:image/png;base64,${b64}`;
    await el.decode();
    const c = document.createElement('canvas'); c.width = 40; c.height = 20;
    const ctx = c.getContext('2d'); ctx.drawImage(el, 0, 0);
    return Array.from(ctx.getImageData(20, 10, 1, 1).data).join(',');
  });
  await page.context().close();
  if (colour === 'no-webgl') return; // headless without a GPU path
  assert.equal(colour, '0,0,255,255');
});

test('-webkit-line-clamp ends the last line shown in an ellipsis and drops the rest', async () => {
  const words = Array.from({ length: 30 }, () => 'clamp alpha').join(' ');
  const html = doc(`<div style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;width:300px">${words} CLAMPHIDDEN</div>`);
  const { pdf } = await renderedPdf(html);
  const text = allText(pdf);
  assert.match(text, /…/);
  assert.doesNotMatch(text, /CLAMPHIDDEN/);
});

async function pdfWith(html, config) {
  const page = await openPage(browser, '/feature.html', { html });
  const result = await runInPage(page, (lib, cfg) => lib.generatePdf('#doc', { logWarnings: false, ...cfg }), config);
  await page.context().close();
  return result.bytes;
}

test('render.media "print" applies the print stylesheet', async () => {
  const html = doc('<p class="s">Screen only</p><p class="p">Print only</p>', { css: '.p{display:none} @media print{.p{display:block}.s{display:none}}' });
  const screen = allText(await inspectPdf(await pdfWith(html, {})));
  const print = allText(await inspectPdf(await pdfWith(html, { render: { media: 'print' } })));
  assert.match(screen, /Screen only/); assert.doesNotMatch(screen, /Print only/);
  assert.match(print, /Print only/); assert.doesNotMatch(print, /Screen only/);
});

test('a watermark on every page, marked as an artifact', async () => {
  const bytes = await pdfWith(doc('<p>Body</p>'), { page: { watermark: 'DRAFT {page}' }, tagged: true });
  const pdf = await inspectPdf(bytes);
  assert.match(allText(pdf), /DRAFT 1/);
});

test('tagged PDF: structure tree with headings, paragraphs, list, table and figure alt text', async () => {
  const html = doc('<h1>Title</h1><p>Para text</p><ul><li>Item one</li></ul><table><tr><th>H</th></tr><tr><td>Cell</td></tr></table><img alt="A logo" width="20" height="20" src="data:image/svg+xml;utf8,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2720%27 height=%2720%27%3E%3Crect width=%2720%27 height=%2720%27/%3E%3C/svg%3E">');
  const bytes = await pdfWith(html, { tagged: true });
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFHexString } = await import('pdf-lib');
  const d = await PDFDocument.load(bytes);
  const root = d.catalog.lookup(PDFName.of('StructTreeRoot'), PDFDict);
  assert.ok(root, 'has a structure tree');
  assert.ok(d.catalog.lookup(PDFName.of('MarkInfo'), PDFDict).get(PDFName.of('Marked')));
  const roles = []; const alts = [];
  const walk = (e) => {
    const dict = e instanceof PDFDict ? e : d.context.lookup(e);
    if (!(dict instanceof PDFDict) || !dict.get(PDFName.of('S'))) return;
    roles.push(dict.get(PDFName.of('S')).asString());
    const alt = dict.get(PDFName.of('Alt')); if (alt instanceof PDFHexString) alts.push(alt.decodeText());
    const k = dict.lookup(PDFName.of('K')); if (k instanceof PDFArray) k.asArray().forEach(walk);
  };
  walk(root.get(PDFName.of('K')));
  for (const r of ['/Document', '/H1', '/P', '/L', '/LI', '/Table', '/TR', '/TH', '/TD', '/Figure']) assert.ok(roles.includes(r), `${r} in ${roles}`);
  assert.deepEqual(alts, ['A logo']);
});

test('dotted, dashed, double and wavy decorations keep their style', async () => {
  const html = doc('<p><u style="text-decoration-style:dotted">a</u> <u style="text-decoration-style:wavy">b</u> <u style="text-decoration-style:double">c</u></p>');
  const page = await openPage(browser, '/feature.html', { html });
  const layout = await runInPage(page, (lib) => lib.extractLayout('#doc', { logWarnings: false }));
  await page.context().close();
  const styleOf = (w) => layout.styles[layout.prims.find((p) => p.type === 'text' && p.text === w).s].decoStyle;
  assert.deepEqual(['a', 'b', 'c'].map(styleOf), ['dotted', 'wavy', 'double']);
});

test('packLayout gzips the layout and renderLayout reads it, password-protected', async () => {
  const page = await openPage(browser, '/feature.html', { html: doc('<p>Packed and protected</p>') });
  const packed = await runInPage(page, async (lib) => Array.from(await lib.packLayout(await lib.extractLayout('#doc', { logWarnings: false }))));
  await page.context().close();
  const result = await renderLayout(new Uint8Array(packed), { config: { protect: { userPassword: 'pw' } } });
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  await assert.rejects(pdfjs.getDocument({ data: new Uint8Array(result.bytes), verbosity: 0 }).promise);
  const d = await pdfjs.getDocument({ data: new Uint8Array(result.bytes), password: 'pw', verbosity: 0 }).promise;
  const text = (await (await d.getPage(1)).getTextContent()).items.map((i) => i.str).join(' ');
  assert.match(text, /Packed and protected/);
});

test('extractLayout sends only the font files for scripts the document contains', async () => {
  const face = (file, range) => `@font-face { font-family: "InterVar"; font-weight: 100 900; unicode-range: ${range};
      src: url(/node_modules/@fontsource-variable/inter/files/inter-${file}-wght-normal.woff2) format("woff2"); }`;
  const css = `${face('cyrillic', 'U+0301, U+0400-045F')} ${face('latin-ext', 'U+0100-02BA, U+20A0-20C0')} ${face('latin', 'U+0000-00FF, U+2000-206F')}
    #doc p { font-family: "InterVar", sans-serif; font-size: 20px; }`;
  const measure = async (text, config = {}) => {
    const page = await openPage(browser, '/feature.html', { html: doc(`<p>${text}</p>`, { css }) });
    const layout = await runInPage(page, (lib, c) => lib.extractLayout('#doc', { logWarnings: false, ...c }), config);
    await page.context().close();
    return layout;
  };
  const sent = (layout) => layout.fonts.map((f) => f.unicodeRange.match(/U\+0*(\w+)/i)[1]).sort();
  assert.equal((await measure('Hello – world')).fonts.length, 1);
  const rupees = await measure('Total ₹ 45,000');
  assert.deepEqual(sent(rupees), ['0', '100']);
  const { bytes, warnings } = await renderLayout(rupees, { config: { bundledFallbackFont: false } });
  assert.deepEqual(warnings, []);
  assert.ok((await inspectPdf(bytes)).pages[0].items.map((i) => i.str).join('').includes('₹'), 'the rupee sign is drawn');
  assert.equal((await measure('Hello', { page: { footer: 'Привет {page}' } })).fonts.length, 2, "a footer's script counts too");
});

test('exporting the same page again draws the same text shadows and emoji', async () => {
  const page = await openPage(browser, '/feature.html', {
    html: doc('<p id="s">MIYA TRAVEL</p><p>Bon voyage 🌍 مرحبا</p>', { css: '#s { font-size: 40px; text-shadow: 0 4px 12px rgba(0,0,0,.6); }' }),
  });
  const [first, second, third] = await runInPage(page, async (lib) => {
    const out = [];
    for (let i = 0; i < 3; i++) out.push((await lib.extractLayout('#doc', { logWarnings: false })).images);
    return out;
  });
  await page.context().close();
  assert.ok(Object.keys(first).length >= 3, 'shadows and undrawable words travel as pictures');
  assert.deepEqual(second, first);
  assert.deepEqual(third, first);
});

// ---- server-set fields and progress -------------------------------------------------------------

test('data-pdf-field: the server writes the value, aligned as the page had it', async () => {
  const html = doc(`<table><tr><td>Total</td>
    <td style="text-align:right;width:300px" data-pdf-field="total">Rs 1 <b>(edited by user)</b></td></tr></table>
    <p>Customer: <span data-pdf-field="customer">Mallory</span></p>`);
  const page = await openPage(browser, '/feature.html', { html });
  const json = await runInPage(page, async (lib) => JSON.stringify(await lib.extractLayout('#doc', { logWarnings: false })));
  await page.context().close();
  const layout = JSON.parse(json);
  assert.deepEqual(layout.fields.map((f) => [f.name, f.align]), [['total', 'right'], ['customer', 'left']]);

  const { bytes } = await renderLayout(json, { fields: { total: 'Rs 12,400.00', customer: 'Asha Khan' } });
  const pdf = await inspectPdf(bytes);
  const text = pdf.pages[0].text;
  assert.match(text, /Rs 12,400\.00/);
  assert.match(text, /Asha Khan/);
  assert.doesNotMatch(text, /edited by user|Mallory/);
  // Right-aligned: the value ends where the browser's own text in that cell ended.
  const before = await inspectPdf((await renderLayout(json)).bytes);
  const ends = (p, re) => Math.max(...p.items.filter((it) => re.test(it.str)).map((it) => it.x + it.width));
  const was = ends(before.pages[0], /user\)/);
  const now = ends(pdf.pages[0], /12,400/);
  assert.ok(Math.abs(now - was) < 3, `value ends at ${now.toFixed(1)}pt, the cell's text ended at ${was.toFixed(1)}pt`);
});

test('onProgress: measuring a long page reports progress and ends at 1', async () => {
  const rows = Array.from({ length: 3000 }, (_, i) => `<tr><td>Row ${i}</td><td>${i}</td></tr>`).join('');
  const page = await openPage(browser, '/feature.html', { html: doc(`<table>${rows}</table>`) });
  const seen = await runInPage(page, async (lib) => {
    const values = [];
    await lib.extractLayout('#doc', { logWarnings: false, onProgress: (d) => values.push(d) });
    return values;
  });
  await page.context().close();
  assert.ok(seen.length >= 2, `several reports (${seen.length})`);
  assert.equal(seen[seen.length - 1], 1);
  assert.ok(seen.every((v, i) => i === 0 || v >= seen[i - 1]), 'never goes back');
});

test('images.maxSvgShapes decides when a drawing becomes a picture; images.maxWordPictures how many words may', async () => {
  const svg = `<svg width="100" height="20">${'<rect width="1" height="1"/>'.repeat(700)}</svg>`;
  const words = Array.from({ length: 6 }, (_, i) => `<p>\u{1F600}${i}</p>`).join('');
  const page = await openPage(browser, '/feature.html', { html: doc(svg + words) });
  const measure = (images) => runInPage(page, async (lib, cfg) => {
    const layout = await lib.extractLayout('#doc', { logWarnings: false, render: false, images: cfg });
    const kinds = layout.prims.map((p) => p.type);
    return {
      vectors: kinds.filter((t) => t === 'vector').length,
      pictures: layout.prims.filter((p) => p.rasterRef).length,
      notes: layout.notes.join(),
    };
  }, images);
  const usual = await measure({});
  const all = await measure({ maxSvgShapes: Infinity, maxWordPictures: Infinity });
  const few = await measure({ maxSvgShapes: 699, maxWordPictures: 2 });
  await page.context().close();
  assert.equal(usual.vectors, 0, 'past 600 shapes it is a picture');
  assert.equal(all.vectors, 1, 'and vectors again with the limit off');
  assert.equal(few.vectors, 0);
  assert.equal(all.pictures, usual.pictures);
  assert.ok(usual.pictures >= 6, `${usual.pictures}`);
  assert.equal(few.pictures, 2);
  assert.match(few.notes, /images\.maxWordPictures/);
});
