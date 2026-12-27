# Migrating

[Docs](./README.md) › Migrating

## From html2pdf.js

html2pdf.js takes a picture of the element and slices it into pages. This package draws the
element as real text and shapes, and breaks pages between lines instead of through them. Most
options become unnecessary; the rest map like this.

```js
// Before
html2pdf()
  .set({
    margin: 10,
    filename: 'invoice.pdf',
    image: { type: 'jpeg', quality: 0.98 },
    html2canvas: { scale: 2 },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
    pagebreak: { mode: ['avoid-all', 'css'] },
  })
  .from(element)
  .save();

// After
import { downloadPdf } from '@kaisarsofi/html-to-pdf';
await downloadPdf(element, 'invoice.pdf', { page: { margin: 28 } }); // 10 mm = 28 pt
```

| html2pdf.js | This package |
|---|---|
| `margin` (in `jsPDF.unit`) | `page.margin`, in points (1 mm = 2.835 pt). Default 36 pt. |
| `filename` | The second argument of `downloadPdf`. |
| `jsPDF.format: 'a4' \| 'letter'` | `page.size: 'A4' \| 'LETTER'`, or `{ width, height }` in points. Or a CSS `@page { size }` rule. |
| `jsPDF.orientation: 'landscape'` | `page.size: { width: 841.89, height: 595.28 }`, or `@page { size: A4 landscape }`. |
| `html2canvas.scale`, `image.type`, `image.quality` | Not needed: text and shapes are vector. Photos keep `images.pixelRatio` (default 2) and `images.quality`. |
| `pagebreak.mode: 'avoid-all'` | The default: lines, rows, images and small cards are never cut. |
| `pagebreak.mode: 'css'` | The default: `break-before`, `break-after` and `break-inside` are honoured. |
| `pagebreak.before: '.chapter'` | CSS `.chapter { break-before: page }`, or `data-pdf-break="before"`. |
| `pagebreak.after` | CSS `break-after: page`, or `data-pdf-break="after"`. |
| `pagebreak.avoid: '.card'` | CSS `.card { break-inside: avoid }`, or `data-pdf-break="avoid"`. |
| `<div class="html2pdf__page-break">` | `<div style="break-before: page"></div>` |
| `.outputPdf('arraybuffer')` | `(await generatePdf(element)).bytes` |
| `.outputPdf('bloburl')` | `URL.createObjectURL(new Blob([(await generatePdf(element)).bytes], { type: 'application/pdf' }))` |
| `data-html2canvas-ignore` | `data-pdf-hide` |

What changes in the output: text can be selected, searched and read aloud; files are typically
9–150 times smaller (see [comparison.md](./comparison.md)); and pages break between lines, so
there is no line sliced in half at the bottom of a page. Web fonts are embedded as fonts, WOFF2 and
variable ones included (see [fonts.md](./fonts.md)).

## From jsPDF's `html()`

```js
// Before
const doc = new jsPDF({ unit: 'pt', format: 'a4' });
await doc.html(element, { margin: 36, width: 523, windowWidth: 820, autoPaging: 'text' });
doc.save('invoice.pdf');

// After
import { downloadPdf } from '@kaisarsofi/html-to-pdf';
await downloadPdf(element, 'invoice.pdf', { page: { margin: 36 } });
```

`width` and `windowWidth` are not needed: the element is laid out at desktop width and fitted to the page. Fonts
need no converting or `addFont`: the page's own `@font-face` files are used. To keep drawing with jsPDF's own
`text()` and `rect()`, stay with jsPDF: this package copies a page and has no drawing commands.

## From Puppeteer or Playwright `page.pdf()`

`page.pdf()` re-lays the page out with its print stylesheet and needs a browser on your server
for every PDF. With this package you can make the PDF in the user's browser, or measure there and
write it on your server without a browser (see [server.md](./server.md)). For PDFs your server
starts itself, keep the headless browser but only to measure: `pdfFromPage()` takes the same
Playwright or Puppeteer page.

```js
// Before
const page = await browser.newPage();
await page.setContent(html, { waitUntil: 'load' });
const pdf = await page.pdf({
  format: 'A4',
  margin: { top: '20mm', bottom: '20mm', left: '15mm', right: '15mm' },
  printBackground: true,
  displayHeaderFooter: true,
  headerTemplate: '<span></span>',
  footerTemplate: '<div style="font-size:9px;width:100%;text-align:center">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
});

// After
import { pdfFromPage } from '@kaisarsofi/html-to-pdf/headless';
const page = await browser.newPage();
const { bytes } = await pdfFromPage(page, {
  html,
  config: {
    page: {
      size: 'A4',
      margin: { top: 56.7, bottom: 56.7, left: 42.5 }, // 20 mm, 15 mm
      footer: 'Page {page} of {pages}',
    },
  },
});
```

| `page.pdf()` | This package |
|---|---|
| `format` | `page.size` |
| `width` / `height` | `page.size: { width, height }` in points |
| `landscape: true` | Swap the width and height, or `@page { size: A4 landscape }` |
| `margin` | `page.margin` in points (left and right are the same) |
| `printBackground: true` | Always: backgrounds, gradients and borders are drawn |
| `displayHeaderFooter`, `headerTemplate`, `footerTemplate` | `page.header` / `page.footer` with `{page}`, `{pages}`, `{title}`, `{date}` |
| `<span class="pageNumber">` / `totalPages` / `title` / `date` | `{page}` / `{pages}` / `{title}` / `{date}` |
| `preferCSSPageSize: true` | The default: CSS `@page` size and margins are used unless the config sets them |
| `scale` | `render.contentWidth`: the width the element is laid out at before it is fitted to the page |
| `outline: true` | The default: headings become bookmarks (`outline`) |
| `tagged: true` | `tagged: true` |

The layout differs on purpose: `page.pdf()` uses the print stylesheet at the paper's width, while
this package copies the screen layout at desktop width and fits it to the page. To get a narrower,
larger-text layout, set `render.contentWidth` (for example `700`).
