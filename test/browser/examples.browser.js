/**
 * Every example page, through the real library in Chromium. Checks what the library promises:
 * a PDF comes out, its text is real (selectable) text, the words on the page are in it, and in
 * the paginated layout no line of text is cut by a page edge.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openPage, runInPage, inspectPdf, EXAMPLES } from './harness.js';

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

const MARGIN = 36; // the paginated default

/** Words that are visible on the page, to check the PDF carries the text. */
async function visibleWords(page) {
  return page.evaluate(() => {
    const el = document.querySelector('#content');
    const words = (el.innerText || '').split(/\s+/).filter((w) => /^[A-Za-z]{5,}$/.test(w));
    return [...new Set(words)];
  });
}

for (const file of EXAMPLES) {
  test(`${file}: paginated (default) layout`, async () => {
    const page = await openPage(browser, `/examples/${file}`);
    const result = await runInPage(page, (lib) => lib.generatePdf('#content', { logWarnings: false }));
    assert.ok(result.pageCount >= 1, 'at least one page');
    assert.ok(result.bytes.length > 1000, 'a non-trivial PDF');

    const pdf = await inspectPdf(result.bytes);
    assert.equal(pdf.pages.length, result.pageCount, 'pageCount matches the file');

    // Real text, and the page's words are in it.
    const text = pdf.pages.map((p) => p.text).join(' ');
    const words = await visibleWords(page);
    const missing = words.filter((w) => !text.includes(w));
    assert.ok(
      missing.length <= Math.max(2, words.length * 0.02),
      `words missing from the PDF: ${missing.slice(0, 10).join(', ')}`,
    );

    // No text cut by a page edge: every text item sits inside the page's content area.
    for (const [i, p] of pdf.pages.entries()) {
      for (const it of p.items) {
        const top = it.y + it.size * 0.8;
        const bottom = it.y - it.size * 0.25;
        assert.ok(
          top <= p.height - MARGIN + 1.5 && bottom >= MARGIN - 1.5,
          `page ${i + 1}: "${it.str}" crosses the page edge (y=${it.y.toFixed(1)}, size=${it.size.toFixed(1)})`,
        );
      }
    }
    assert.deepEqual(page.pageErrors, [], 'no errors in the page');
    await page.context().close();
  });

  test(`${file}: flow layout`, async () => {
    const page = await openPage(browser, `/examples/${file}`);
    const result = await runInPage(page, (lib) =>
      lib.generatePdf('#content', { layout: 'flow', render: false, logWarnings: false }),
    );
    const pdf = await inspectPdf(result.bytes);
    assert.equal(pdf.pages.length, result.pageCount);
    assert.ok(pdf.pages.some((p) => p.items.length > 0), 'has text');
    await page.context().close();
  });
}
