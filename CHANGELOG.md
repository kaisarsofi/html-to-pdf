# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] — 2026-12-31

Your server stays responsive while it writes PDFs. Code written for 0.5.0 keeps working, and the PDFs look the same.

### Changed

- **On Node, PDFs are written on worker threads**, so a long one no longer holds up your server's other requests.
  Nothing to change in your code: `htmlToPdf()`, `renderLayout()`, `storePdf()`, `pdfFromPage()`,
  `createPdfHandler()` and `nodePdfHandler()` do it by themselves, and make the same PDFs. Up to four threads start
  when first needed, and each uses memory of its own. `pool: false` writes on the calling thread, as before. Where
  threads cannot start, that happens by itself, with a warning. Browsers, edge runtimes, Bun, Deno and AWS Lambda
  work as before. See [server.md](./docs/server.md#worker-threads).
- **Your server uses more memory**, most of all for PDFs with many large images. Read
  [how much](./docs/server.md#memory) before updating a small container.
- `pdfKey()`, and the `key` that `storePdf()` and the handlers use, include the version as always, so stored PDFs are
  written again once.

### Added

- `createPdfPool()`, from the new entry point `@kaisarsofi/html-to-pdf/node-pool`, to set the number of threads, and
  limits on their queue, time and memory. Pass it as `pool`.

## [0.5.0] — 2026-12-27

PDFs can now be made on a server without Chrome, web fonts embed as they are, and pages break like a
printed document. Code written for 0.4.2 keeps working; what looks different is under
[Changed](#changed-in-050).

### Added: PDFs on a server

- **The browser measures, your server writes.** `openPdf('#invoice', '/api/pdf')` measures the page, sends it
  and opens the result; `requestPdf()` returns the server's answer, and `layoutFile()` the file to send. The
  server needs no browser: Node, Bun, Deno, serverless and edge. New entry point
  `@kaisarsofi/html-to-pdf/server`. See [server.md](./docs/server.md).
- **A ready-made endpoint.** `createPdfHandler()` (Next.js, Hono, Bun, Deno, Workers) and `nodePdfHandler()`
  (Express, Node's http, Fastify, NestJS), with `authorize`, per-request `options`, `save` and `find`, a body
  limit, and a limit on PDFs written at once. `createPdfResponder()` for any other framework.
- **To build your own:** `renderLayout()`, `storePdf()`, `extractLayout()`, `packLayout()`, `validateLayout()`,
  `acceptLayouts()`, `pdfKey()`, `pdfFileName()`, `LayoutError`, `LAYOUT_CONTENT_TYPE` and `VERSION`.
- **Values only the server decides.** Text of elements marked `data-pdf-field="name"` is replaced by the
  server's `fields: { name: value }`. A page that lacks a required field is refused.
- **HTML to PDF with no browser at all.** `htmlToPdf(html, { data })` from `@kaisarsofi/html-to-pdf/lite` lays out
  everyday HTML and CSS itself: tables, flexbox, grid, images, SVG, gradients, shadows, `@page`, and the CSS
  Tailwind 3 writes. With `{{ }}` templates and four examples. See [lite.md](./docs/lite.md).
- **PDFs your server starts from a full page.** `pdfFromPage()` from `@kaisarsofi/html-to-pdf/headless` measures in
  a Playwright or Puppeteer page you provide, and writes the PDF in Node.
- **Limits you can change.** Safe defaults for pages, sizes, images, fonts and text in one `limits` option:
  raise, lower, or switch off with `Infinity`. See [limits.md](./docs/limits.md).

### Added: pages

- `page.header` and `page.footer`, with `{page}`, `{pages}`, `{title}` and `{date}`; `page.watermark`.
- A table's `<thead>` repeats on each page the table continues on (`page.repeatTableHeaders`).
- CSS `break-before` and `break-after: page`, `page-break-*`, and `data-pdf-break="before"` / `"after"`.
- Orphans and widows: at least two lines of a paragraph on each side of a break (`page.orphans`, `page.widows`).
- Page size and margins from the stylesheet's `@page` rule when the options leave them unset (`page.cssPageRule`).
- `previewPageBreaks()` draws the breaks on the live page while you work on it.

### Added: what the PDF shows

- **WOFF2 and variable fonts** (Google Fonts, Fontsource, `next/font`), at each weight the text uses. They fell
  back to Helvetica before.
- **Any script and emoji.** A word no font in the PDF can draw is drawn by the browser as a sharp picture, with
  invisible text over it to copy and search (`rasterFallback`). It came out as "?" before.
- Form fields with their current values, list bullets and numbers, `::before` and `::after` with counters.
- `<canvas>` and WebGL charts, SVG images, and same-site `<iframe>`s in full.
- `text-shadow`, small caps, vertical writing, gradient text, `-webkit-text-stroke`, `text-overflow: ellipsis`
  and `-webkit-line-clamp`; line-through, overline, dotted, dashed, double and wavy decorations.
- Boxes that scroll on screen print all of their content (`render.expandScrollAreas`), and an element hidden with
  `display: none` still makes a PDF.
- `render.media: 'print'` applies the page's print stylesheet.

### Added: the document

- `tagged: true`: a PDF tagged for screen readers.
- `protect`: AES-256 passwords and permissions.
- `metadata`: title, author, subject, keywords, creator, language.
- Bookmarks from the headings (`outline`), and links to `#id` that jump to the right page.

### Added: for developers

- React: `usePdf()` and `<PdfButton>` from `/react`, or from `/react-lazy`, which loads the library on first use.
- `onProgress` reports how much of the page has been measured. Measuring pauses every 30 ms, so a long page stays
  responsive.
- `images.maxSvgShapes` and `images.maxWordPictures` change when a drawing or a word becomes a picture.
- New guides: [getting started](./docs/getting-started.md), [recipes](./docs/recipes.md),
  [migrating](./docs/migrating.md), and a [comparison](./docs/comparison.md) with five other tools, measured by
  `npm run compare`.

### Fixed since 0.5.0-beta.0

- **Lite:** an unclosed `{{` followed by a long run of spaces, or many `{{`, no longer hangs the template. Deeply
  nested blocks or `@media`, data that cannot be turned into text, and HTML that is not a string no longer end in a
  bare `RangeError` or `TypeError`.

### Security

- A crafted PNG could hang the process writing the PDF, or use far more memory and time than the image
  limits allow. PNGs are now checked and stripped to their picture before decoding; animated, damaged
  and oversized ones are left out with a warning.
- An `authorize` that threw could end a Node server using `nodePdfHandler()`. It now answers `500` and
  calls `onError`.

### Changed in 0.5.0

These are on by default, so a document can look different from 0.4.2:

- A heading or `<thead>` is no longer left alone at the foot of a page: it moves to the next one. Set
  `page.keepHeadingsWithNext: false` for the old behaviour.
- Table headers repeat, breaks and `@page` in your CSS are followed, and web fonts, markers and form values that
  were missing before are drawn.
- `data-pdf-hide` is honoured with `render: false` too.
- The PDF's producer and creator are now `@kaisarsofi/html-to-pdf`.
- Writing a PDF takes about half the time, and its text is stored more compactly.
- About 240 KB gzipped loads before the first PDF. Use `/react-lazy`, or `import()`, to load it on the first click.

### Fixed

- Server: `storePdf()` includes `fields`, `config` and `ignoreLayoutConfig` in its key, so a changed server value
  is not answered with the old PDF; `nodePdfHandler()` on Fastify keeps the headers set by hooks and plugins
  (CORS, cookies), and answers 405 to a method other than POST.
- `<PdfButton>` in `0.5.0-beta.0` did nothing unless it was given `onDone`.
- Documentation samples that did not type-check under `strict` TypeScript.
- Boxes whose borders differ in colour are drawn as a browser draws them: arrows made from borders are triangles
  and not rectangles, and the border follows round corners.
- A dashed or dotted border on some sides only (`border-bottom: 1px dashed`) was drawn solid.
- Text in Devanagari and other Indic scripts, Khmer and Myanmar no longer throws `regeneratorRuntime is not
  defined` when an embedded font draws it.
- A line that started exactly at a page break was also written, out of sight, on the page before, so copy and
  search found it twice.
- Images given as bytes were always embedded as PNG; JPEG bytes are now recognised.
- Text inside a closed `<details>` was drawn over the page, and text cut off by `overflow` stayed in the PDF as
  invisible text.
- An unused standard font was embedded beside every custom font.

### Security

What a browser sends to a server is untrusted, and is treated so from this first version:

- It is validated and bounded before use. A malformed, cut-off or oversized upload is a `LayoutError` (`400`).
- It cannot make the server fetch a URL, and only `http`, `https`, `mailto` and `tel` links are kept.
- It cannot set passwords, fonts or limits: only page setup, links, outline, metadata and tagging are read.

## [0.4.2] — 2026-11-09

### Added

- `prepareDownloads()` optionally registers the download worker ahead of the first tap.
- `download.after` controls what follows a direct download on iPhone and iPad. Use
  `'dialog'` (default) to offer a View PDF button, `'preview'` to open the PDF in the
  current tab, or `'none'` to skip the follow-up.

### Fixed

- `downloadPdf` starts iPhone and iPad downloads from the user's tap and streams the PDF
  through the bundled service worker as soon as the file is ready. If the worker is
  unavailable, a Save PDF button gives the user a second tap to save the file.

### Changed

- The README now shows step-by-step animated WebP demos for downloading PDFs and comparing
  page modes.

## [0.4.0] — 2026-10-21

### Changed

- **`page.mode` now defaults to `'paginated'` instead of `'continuous'`.** A no-config
  `downloadPdf(element)` produces regular A4 pages, with a 36pt margin, broken where no line,
  row, image or card is crossing. Most people reaching for an HTML-to-PDF library want a
  document that prints and attaches like every other PDF, and the old default surprised them
  with a single page metres long.

  To keep the previous behaviour, ask for it:

  ```ts
  await downloadPdf(element, 'doc.pdf', { page: { mode: 'continuous' } });
  ```

  `'continuous'` still defaults its margin to 0, since a margin around a page made exactly as
  tall as the document reads as a border rather than page padding.

### Docs

- README rewritten to lead with a hero demo, one-paragraph description and the two-line
  integration, with reference material linked rather than inlined.
- New demo media generated from real output: `hero.gif` and `modes.gif`.

## 0.3.4 — 2026-10-21

First public release, published as `@kaisarsofi/html-to-pdf`.

Turn any element on the page into a real vector PDF, in the browser, with no headless
browser and no server round-trip. The element is measured where the browser already laid it
out, then drawn as PDF objects — so text stays selectable and searchable, and page breaks
land where nothing is crossing them.

### Output

- **`layout: 'preserve'` (default)** — an exact copy of the on-screen layout: text in the
  page's own fonts, backgrounds, gradients, borders, rounded corners, rounded image crops,
  images, inline SVG icons and clickable `http` / `mailto:` / `tel:` links.
- **`layout: 'flow'`** — re-stacks text, images and table rows into pages, for
  document-like pages where the designed layout does not matter.
- **CSS effects drawn as vector shapes** — `transform` (including nested), `clip-path`
  basic shapes, and outer `box-shadow`.

### Pages

- **One continuous page by default**, exactly as long as the document: nothing is cut and
  nothing is left blank.
- **`page.mode: 'paginated'`** for regular pages, with breaks chosen from the measured
  geometry so no line, row, image or card is split, and a page is only closed when the next
  piece genuinely does not fit.
- **`page.maxHeight`** splits a very long continuous document into several tall pages, for
  viewers that scroll a single huge page jerkily. A document past the PDF page-size limit
  (about 19,200 CSS px) falls back automatically.

### Rendering

- The element is copied into a **hidden 1440px-wide frame in the light theme** before
  measuring, so output never depends on the reader's window size or dark mode. Content width
  is measured and held between 900 and 1200px, so a phone still gets a desktop-width
  document. `render: false` opts out.
- **`render.view: 'responsive'`** instead follows the device that downloads: a phone gets the
  page's mobile layout, anything wider gets desktop.
- **`data-pdf-hide`** removes an element, **`data-pdf-skip`** skips it and its contents, and
  **`data-pdf-break="avoid"`** keeps a block off a page break.

### Fonts

- The page's own `@font-face` files are embedded automatically — static TTF, OTF and WOFF.
- **WOFF2 and variable fonts cannot be embedded** (the subsetter cannot read them), which is
  what `next/font` and Google Fonts serve. A standard face is substituted and `warnings`
  says so once.
- **Bundled static Inter** is substituted automatically in exactly that case, so the common
  `next/font` setup still gets its real typeface.
- **Bundled Noto Sans** covers characters nothing else can draw, including `₹`. Both bundles
  load lazily — a PDF that needs neither never fetches them.
- Faces whose `unicode-range` excludes basic Latin are used for just the characters the main
  face lacks, and `fallbackFonts` adds your own chain.

### Images

- Embedded at 2 device pixels per drawn CSS pixel by default; an image close to the size it
  is drawn at is embedded untouched.
- An image the browser refuses to let the page read (no CORS headers on the host) is left
  out and named in `warnings`, with `images.loader` as the escape hatch.

### Errors

- A missing font, glyph or image never throws. Everything that changed the output comes back
  in `warnings`, and CSS that could only be approximated in `notes`.

### Project

- MIT licensed; bundled font licences in `NOTICE`.
- TypeScript throughout, with declarations shipped in `dist/`.
- 71 tests covering layout extraction, page breaking, pagination, colour parsing, SVG paths
  and config resolution, run on Node 18, 20 and 22.

[0.6.0]: https://github.com/kaisarsofi/html-to-pdf/compare/24c2b45...main
[0.5.0]: https://www.npmjs.com/package/@kaisarsofi/html-to-pdf/v/0.5.0
[0.4.2]: https://www.npmjs.com/package/@kaisarsofi/html-to-pdf/v/0.4.2
[0.4.0]: https://www.npmjs.com/package/@kaisarsofi/html-to-pdf/v/0.4.0
