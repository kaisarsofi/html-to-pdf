# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.0] — Unreleased

### Added

- **HTML to PDF with no browser at all.** `htmlToPdf(html, { data })` from the new
  `@kaisarsofi/html-to-pdf/lite` entry point lays out HTML and everyday CSS itself: text, lists,
  tables, flexbox, grid, images, SVG, gradients, box shadows, `@page`, page breaks, and the CSS Tailwind 3 writes. For invoices, quotes, statements and itineraries made
  on a server. With `{{ }}` templates, four examples, and `warnings` for what it does not support. Its
  layout is tested word by word against Chrome's. See [docs/lite.md](./docs/lite.md).
- **A ready-made server endpoint.** `createPdfHandler()` (web `Request` → `Response`: Next.js, Hono,
  Bun, Deno, Workers) and `nodePdfHandler()` (Express, Node's http, Fastify, NestJS) receive the
  measured page, write the PDF and answer it, or store it and answer a link (`save`, `find`). With
  `authorize`, per-request `options`, a body limit, a concurrency limit with a queue (`503` past it),
  and errors that never reveal the server's details. `createPdfResponder()` for any other framework.
- **Values only the server decides.** Elements marked `data-pdf-field="name"` have their text
  replaced by the server's `fields: { name: value }`, aligned as the element's text was. A layout
  that lacks a required field is refused, so a user cannot edit a price or a name before sending.
- **Every limit can be changed.** `limits` now covers width, shapes, list entries, and text, label and link
  length too, and is accepted by the handlers and `/lite` as well. Raise one, lower it, or switch it off with
  `Infinity`; a value that makes no sense throws a `RangeError`, and an error names the limit to raise.
  `images.maxSvgShapes` and `images.maxWordPictures` do the same in the browser. No existing default is
  stricter, and several are looser. New: a font may unpack to at most 200 MB (`maxUnpackedFontBytes`).
  See [docs/limits.md](./docs/limits.md).
- `onProgress` reports how much of the page has been measured, and measuring now pauses every 30 ms
  so a long page stays responsive.

### Fixed

- An upload that was cut off, or unpacks to more than `limits.maxLayoutBytes`, throws `LayoutError`, so an
  endpoint answers `400`; it was a plain error, and a `500`. So do a document over `limits.maxPages` and one
  whose margins leave no room for content.
- The build clears earlier output first. A package made in a folder with an older build in it also held two
  fonts nothing used (0.8 MB packed).

### Stored PDFs

- `pdfKey`, `storePdf` and the handlers name a PDF by its content and this package's version. Moving to this
  version writes stored PDFs again on their next request; older files stay where they are.

### Security

- A layout's `config` can no longer set server-only options: only page setup, links, outline,
  metadata, tagging and the bundled fallback font are read from it (`browserConfig`). Before, a
  client could send `protect` and have the server lock the PDF with the client's password.
- Image and picture references are looked up as the layout's own keys only, so `constructor` or
  `__proto__` is a `400`, not a crash.
- Images must be PNG or JPEG, and PNGs together may decode to at most `limits.maxImagePixels`
  (100 million) pixels: a 1 MB PNG claiming 20000 × 20000 pixels took 7 s to decode.
- `limits.maxLayoutBytes` defaults to 50 MB (was 150 MB).

- **PDFs written on a server, without a browser there.** `extractLayout()` measures an element in
  the browser and returns its layout as JSON, with the images and fonts it needs inside.
  `renderLayout()` from the new `@kaisarsofi/html-to-pdf/server` entry point writes the PDF from
  it in Node, Bun, Deno, serverless functions or edge runtimes, with the same result as
  `generatePdf`. The layout is versioned and validated (`validateLayout`, `LayoutError`, size
  `limits`). Image and font URLs in it are never fetched, and only http, https, mailto and tel
  links are kept. The server can override any option the client sent.
- **Server-started PDFs.** `pdfFromPage()` from the new `@kaisarsofi/html-to-pdf/headless` entry
  point measures HTML or a URL in a Playwright or Puppeteer page you provide, by injecting a 32 KB
  (gzipped) script, and writes the PDF in Node.
- **Less to set up for PDFs on a server.** In the browser, `openPdf('#invoice', '/api/pdf')` measures, sends and
  opens the result in a tab; `requestPdf()` returns the server's answer, and `layoutFile()` the file to send. On
  the server, `storePdf()` writes a PDF once and returns the stored one while nothing has changed;
  `acceptLayouts()` prepares Fastify and NestJS; `pdfKey()`, `pdfFileName()`, `LAYOUT_CONTENT_TYPE` and `VERSION`
  are there to build your own.
- React: `usePdf()` has `open()` and `request()` for PDFs a server writes, and takes a ref you already have. The new
  `@kaisarsofi/html-to-pdf/react-lazy` entry point has the same bindings and loads the library on first use.
- `protect` is accepted by TypeScript in `renderLayout`'s `config`, as documented.
- [docs/recipes.md](./docs/recipes.md): complete setups for common jobs.
- `page.header` and `page.footer`: text in the page margins, with `{page}`, `{pages}`, `{title}`
  and `{date}` tokens.
- A table's `<thead>` repeats at the top of each page the table continues on
  (`page.repeatTableHeaders`, default on).
- CSS `break-before` / `break-after: page` (and `page-break-*`, and `data-pdf-break="before"` /
  `"after"`) force a new page.
- Links to `#id` inside the document jump to the page that element is on.
- A bookmark outline built from the headings (`outline`, default `<h1>`–`<h3>`).
- `metadata`: title (default: the page's `<title>`), author, subject, keywords, creator and
  language (default: `<html lang>`).
- Orphans and widows: a paragraph never leaves fewer than `page.orphans` lines at the foot of a
  page or carries fewer than `page.widows` lines to the next (default 2 each).
- Page size and margins are read from the stylesheet's `@page` rule (`size: A4 landscape`,
  `margin: 20mm`, inside `@media print` too) when the config leaves them unset
  (`page.cssPageRule`, default on).
- `previewPageBreaks(element, config)` draws where the pages will break on the live page, with
  page numbers, and returns the break positions. A development aid.
- React bindings in the new `@kaisarsofi/html-to-pdf/react` entry point: `usePdf()` (a ref,
  `download()`, `generate()`, busy and error state) and `<PdfButton>`. React is an optional peer
  dependency.
- [docs/comparison.md](./docs/comparison.md): the examples converted by this package,
  html2pdf.js and Chrome's `page.pdf()`, measured by `npm run compare`.
  [docs/migrating.md](./docs/migrating.md) maps html2pdf.js and `page.pdf()` options to this
  package's.
- Browser tests: every example and every feature is run through the real library in headless
  Chromium, Firefox and WebKit, and the PDFs are read back with pdf.js (`npm run test:browser`).
- A gzipped size budget per entry point, checked in CI (`npm run size`).
- **WOFF2 and variable fonts are embedded** (Google Fonts, Fontsource, `next/font`), a variable
  font once per weight the text uses. Before, they fell back to Helvetica.
- **Any script and emoji.** A word no font in the PDF can draw (Arabic, Hebrew, Chinese, Japanese,
  Korean, Thai, emoji, arrows, maths) is drawn by the browser as a high-resolution picture, with
  invisible text over it so it still copies and searches in reading order (`rasterFallback`,
  default on). Before, it came out as "?".
- Form fields print their current values (what the user typed, ticked and chose), with
  checkboxes, radio buttons and selects drawn.
- List bullets and numbers (`start`, `value`, `reversed`, every common `list-style-type`,
  string markers, `<summary>` triangles), sized like Chrome's.
- `::before` / `::after` content, with `counter()`, `counters()`, `attr()` and quotes, and
  decorative pseudo-element boxes.
- `<canvas>` elements (charts) are drawn.
- SVG images (`<img src="logo.svg">`).
- `text-decoration: line-through` and `overline`, decoration colour and thickness, and
  decorations inherited from an ancestor (an underlined link's bold text); `-webkit-text-stroke`;
  gradient text (`background-clip: text`).
- `text-overflow: ellipsis` and `-webkit-line-clamp` draw the ellipsis where Chrome does.
- An element hidden on screen with `display: none` (a print template) still makes a PDF.
- `render.expandScrollAreas` (default on): a box that scrolls vertically prints in full, and
  content wider than its scrolling box (a wide table) is shrunk to fit instead of cut off.
- Vertical writing modes (`vertical-rl`, `vertical-lr`, `sideways-*`): upright CJK characters and
  turned Latin runs, each where the browser put it.
- `font-variant: small-caps` / `all-small-caps`.
- `text-shadow`, blur included: drawn by the browser as a picture under the word, which stays
  real text (copied once).
- **Tagged, accessible PDF** (`tagged: true`): structure tree (headings, paragraphs, lists,
  tables, figures with alt text), decoration marked as artifacts, document language and title.
- **Password protection** (`protect`): AES-256 with user / owner passwords and print, copy,
  modify and annotate permissions.
- `page.watermark`: text across every page, with page tokens.
- `render.media: 'print'` applies the page's print stylesheet.
- `packLayout()`: the layout gzipped for upload (about 14× smaller); `renderLayout` accepts the
  bytes, packed or not, with an unpacked-size limit (`limits.maxLayoutBytes`).
- Dotted, dashed, double and wavy text decorations.
- Faster on long documents: about 1.8× on a 5000-row table on the server (native zlib on Node,
  text written straight to the content stream, page-break bands deduplicated), and its PDF 40%
  smaller.
- Same-origin `<iframe>`s (including `srcdoc` and script-written ones) print their content,
  grown to its full height.
- WebGL canvases made without `preserveDrawingBuffer` are copied during an animation frame.

### Changed

- **Writing a PDF takes about half the time**, less again when a server has seen the font before.
  Each word is shaped once instead of up to three times. On Node, a parsed font is reused by later
  documents (found by its content), and WOFF2 files and images use the native Brotli and deflate.
- `extractLayout` sends only the font files for scripts the document contains. `next/font` splits
  Inter into seven files; an English page now uploads one.
- A heading, a `<thead>`, or anything with `break-after: avoid` is no longer left alone at the
  foot of a page; it moves to the next page with the line that follows it. Set
  `page.keepHeadingsWithNext: false` for the old behaviour.
- The PDF's producer and creator are now `@kaisarsofi/html-to-pdf`.
- `render.hide` (`[data-pdf-hide]`) is honoured with `render: false` too: those elements are
  skipped when the live element is measured, as they were already removed from the desktop copy.

### Fixed

- A dashed or dotted border on some sides only (`border-bottom: 1px dashed`) was drawn solid.
- Text in Devanagari and other Indic scripts, Khmer and Myanmar no longer throws `regeneratorRuntime
  is not defined` when an embedded font draws it.
- **Text shadows were missing from the second export on.** The canvas that draws them (and words no
  font has, such as emoji) was kept from the first export's copy of the page, which is gone by then.
- **A letter could vanish from the PDF with a variable web font.** fontkit writes a glyph's
  repeated flags only when a different flag follows, so a glyph whose last points share a flag
  (the `x` of the Inter that `next/font` serves) was written corrupt and drawn as a gap: "explore"
  came out as "e plore". Subset glyphs are now written by this package, with whole-number
  coordinates, and a test compares every written glyph with its source outline.

- A line that started exactly at a page break was also drawn, clipped out of sight, at the
  bottom of the page before. It was invisible, but copy, search and screen readers found the line
  twice.
- Images given as bytes were always embedded as PNG; JPEG bytes are now recognised.
- Text inside a closed `<details>` was drawn over the page, and text clipped by `overflow` was
  left in the PDF as invisible, selectable text.
- An unused standard font was embedded alongside every custom font.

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

## [0.3.4] — 2026-10-21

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

[0.4.2]: https://github.com/kaisarsofi/html-to-pdf/releases/tag/v0.4.2
[0.4.0]: https://github.com/kaisarsofi/html-to-pdf/releases/tag/v0.4.0
[0.3.4]: https://github.com/kaisarsofi/html-to-pdf/releases/tag/v0.3.4
