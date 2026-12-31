# Roadmap

The aim is the best way to turn HTML into a PDF in JavaScript: exact output, paged as well as a
printed document, and cheap to run wherever the PDF is needed.

The rule for getting there: **beat the others on what users feel (page breaks, output quality,
cost), and include what we cannot beat.** Measuring needs a real layout engine, so we use the
browser's for exact copies. Every "better" claim must be backed by a test or a number
produced by the browser test harness.

## Where we stand

| | Today |
|---|---|
| Browser output | Vector, selectable text, the page's own fonts, gradients, images, links. No line, row or card cut. |
| Page breaks | Forced breaks, keep-together, headings kept with what follows, orphans and widows, repeated table headers, headers and footers with page numbers, `@page` size and margins, a live preview of the breaks. |
| Server | The browser measures and the server writes (`extractLayout` + `renderLayout`), with no Chromium, on worker threads in Node. Server-started PDFs measure in a headless page you provide (`pdfFromPage`). |
| No browser | `/lite` lays out invoice-style HTML and CSS itself, checked word by word against Chrome. |
| PDF features | Metadata, language, bookmark outline, internal and external links, passwords, watermarks, tags for screen readers. |
| Frameworks | `usePdf()` and `<PdfButton>` for React. |
| Proof | Unit tests in Node; every example and feature run in Chromium, Firefox and WebKit and read back with pdf.js; browser-vs-server output compared on every example; a [measured comparison](./docs/comparison.md) with html2pdf.js and Chrome's `page.pdf()` and three other packages; a gzipped size budget per entry point in CI. |

## Next

### 0.7 — Page breaks that beat Chrome's print

- Split a table row taller than a page cleanly between lines, instead of cutting it at the edge.
- Different first, left and right pages (`@page :first`, `:left`, `:right`), and per-element CSS
  `orphans` / `widows`.
- A set of hard documents (long nested tables, flex and grid cards, images near page edges)
  printed by Chrome and by us, compared side by side.
- **Done when:** on that set, we cut no line Chrome cuts, and leave no more empty space.

### 0.8 — Output nobody else makes in a browser

- Tagged PDFs checked against PDF/UA by an outside tool.
- Fillable form fields, which dompdf.js and SnapDOM PDF already have.
- PDF/A for archived documents such as invoices.
- Smaller files: deduplicated images across pages, tighter font subsets.
- **Done when:** output passes veraPDF (PDF/A) and PAC (PDF/UA).

### 0.9 — Developer experience

- Vue and Svelte equivalents of `usePdf()` and `<PdfButton>`.
- Building the PDF off the main thread in the browser too, as dompdf.js does. (Measuring already pauses to keep the page
  responsive, and reports progress.)

### 1.0 — Proof in public

- A docs site with live demos.
- The comparison extended to cut lines (a line split across two pages), on a harder document set.
- The API and the layout format frozen under semver.

## Done in 0.6

PDFs written on worker threads by default on Node, with a fallback to the calling thread, and
`createPdfPool` to set their number and limits.

## Done in 0.5

The server split (`extractLayout` + `renderLayout`, `pdfFromPage`); headers and footers; repeated
table headers; forced breaks; keep-with-next; orphans and widows; `@page`; internal links;
outline; metadata; a layout format 3–5x smaller than its first version; `previewPageBreaks`;
React bindings; tests in three browser engines; the measured comparison and migration guides; a
size budget in CI.

## Decided against, for now

- **All of CSS in our own layout engine.** `/lite` covers documents people write themselves. For
  everything else a browser's own layout is right, and ours would only come close.
- **Rasterising anything that could be vector.** Raster output is what this package exists to
  replace.
