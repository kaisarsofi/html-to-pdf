# Roadmap

The aim is the best way to turn HTML into a PDF in JavaScript: exact output, paged as well as a
printed document, and cheap to run wherever the PDF is needed.

The rule for getting there: **beat the others on what users feel (page breaks, output quality,
cost), and include what we cannot beat.** Measuring needs a real layout engine, so we use the
browser's rather than writing our own. Every "better" claim must be backed by a test or a number
produced by the browser test harness.

## Where we stand

| | Today |
|---|---|
| Browser output | Vector, selectable text, the page's own fonts, gradients, images, links. No line, row or card cut. |
| Page breaks | Forced breaks, keep-together, headings kept with what follows, orphans and widows, repeated table headers, headers and footers with page numbers, `@page` size and margins, a live preview of the breaks. |
| Server | The browser measures and the server writes (`extractLayout` + `renderLayout`), with no Chromium. Server-started PDFs measure in a headless page you provide (`pdfFromPage`). |
| PDF features | Metadata, language, bookmark outline, internal and external links. |
| Frameworks | `usePdf()` and `<PdfButton>` for React. |
| Proof | Unit tests in Node; every example and feature run in Chromium, Firefox and WebKit and read back with pdf.js; browser-vs-server output compared on every example; a [measured comparison](./docs/comparison.md) with html2pdf.js and Chrome's `page.pdf()`; a gzipped size budget per entry point in CI. |

## Next

### 0.6 — Page breaks that beat Chrome's print

- Split a table row taller than a page cleanly between lines, instead of cutting it at the edge.
- Different first, left and right pages (`@page :first`, `:left`, `:right`), and per-element CSS
  `orphans` / `widows`.
- A set of hard documents (long nested tables, flex and grid cards, images near page edges)
  printed by Chrome and by us, compared side by side.
- **Done when:** on that set, we cut no line Chrome cuts, and leave no more empty space.

### 0.7 — Output nobody else makes in a browser

- Tagged PDF (PDF/UA) from the DOM's structure: headings, paragraphs, lists, tables, figures with
  alt text. Screen readers can then read the PDF properly.
- PDF/A for archived documents such as invoices.
- Smaller files: deduplicated images across pages, tighter font subsets.
- **Done when:** output passes veraPDF (PDF/A) and PAC (PDF/UA).

### 0.8 — Developer experience

- Vue and Svelte equivalents of `usePdf()` and `<PdfButton>`.
- Building the PDF off the main thread, with a progress callback, so a long document does not
  freeze the page.

### 1.0 — Proof in public

- A docs site with live demos.
- The comparison extended to jsPDF's `html()` and to cut lines (a line split across two pages),
  on a harder document set.
- The API and the layout format frozen under semver.

## Done in 0.5

The server split (`extractLayout` + `renderLayout`, `pdfFromPage`); headers and footers; repeated
table headers; forced breaks; keep-with-next; orphans and widows; `@page`; internal links;
outline; metadata; a layout format 3–5x smaller than its first version; `previewPageBreaks`;
React bindings; tests in three browser engines; the measured comparison and migration guides; a
size budget in CI.

## Decided against, for now

- **Our own CSS layout engine** (so no browser is needed at all). Rust engines such as Takumi
  are years ahead, and their output still differs from a browser's. If there is demand, an
  adapter that turns another engine's output into our layout is the cheap way in.
- **Rasterising anything that could be vector.** Raster output is what this package exists to
  replace.
