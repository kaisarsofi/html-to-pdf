# Configuration

[Docs](./README.md) › Configuration

Every option is optional. `downloadPdf(element)` with no config produces an exact copy of
the element's desktop layout across A4 pages, broken where no line, row or card is crossing.

```ts
await downloadPdf(element, 'quote.pdf', {
  page: { mode: 'continuous' },
  render: { viewportWidth: 1440, contentWidth: 900, theme: 'light' },
  fonts: [{ family: 'Inter', weight: 400, url: '/fonts/Inter-400.woff' }],
  images: { pixelRatio: 2, quality: 0.95 },
});
```

**On this page:** [Layout](#layout) ·
[Pages](#pages) ·
[Rendering](#rendering) ·
[Fonts](#fonts) ·
[Images](#images) ·
[Other](#other) ·
[Document properties](#document-properties) ·
[Markup hooks](#markup-hooks) ·
[Result](#result) ·
[Downloads](#downloads) ·
[On a server](#on-a-server)

## Layout

| Option | Default | |
|---|---|---|
| `layout` | `'preserve'` | `'preserve'` copies the on-screen layout exactly, with backgrounds, gradients, borders, rounded corners, images, icons, links and text. `'flow'` re-stacks the content as plain text, images and tables — it suits document-like pages but loses designed layouts. |

## Pages

| Option | Default | |
|---|---|---|
| `page.mode` | `'paginated'` | `'paginated'`: regular pages of `size`, cut between lines of text, images and small cards. `'continuous'`: one tall page exactly as long as the document, for something only ever read on a screen. |
| `page.size` | `'A4'` | `'A4'`, `'LETTER'`, or `{ width, height }` in points. Only used when paginated. Unset, the stylesheet's `@page { size }` is used if there is one. |
| `page.maxHeight` | none | Points. In continuous mode, a document taller than this is split into a few equally wide, tall pages. Try `1600` if a viewer scrolls a very long page jerkily. |
| `page.margin` | `36` / `0` | Points, or `{ top, bottom, left }`. `36` for paginated, `0` for continuous (a margin there would frame the whole document rather than pad a page). Unset, the stylesheet's `@page { margin }` is used if there is one. |
| `page.background` | none | `{ r, g, b }` from 0 to 1, painted behind each page. |
| `page.header` | none | Text in the top margin of every page. A string is centred; `{ left?, center?, right?, fontSize?, color?, fontFamily? }` places it. Tokens: `{page}`, `{pages}`, `{title}`, `{date}`. |
| `page.footer` | none | The same, in the bottom margin. `'Page {page} of {pages}'` numbers the pages. |
| `page.watermark` | none | Text across every page: `'DRAFT'`, or `{ text, fontSize?: 72, color?, opacity?: 0.15, angle?: 45, fontFamily? }`. Same tokens as headers. |
| `page.repeatTableHeaders` | `true` | Repeat a table's `<thead>` at the top of every page the table continues on. |
| `page.keepHeadingsWithNext` | `true` | Never end a page right after a heading (or a `<thead>`, or anything with `break-after: avoid`): it moves to the next page with the line that follows it. |
| `page.orphans` | `2` | The fewest lines of a paragraph left at the bottom of a page (1–10). |
| `page.widows` | `2` | The fewest lines of a paragraph carried to the top of the next page (1–10). |
| `page.cssPageRule` | `true` | Read size and margins from the stylesheet's `@page` rule when `size` and `margin` are unset. `false` ignores it. |

The stylesheet's `@page` rule is read the way a browser's print would read it: `size: A4`,
`size: letter landscape`, `size: 210mm 297mm` and `margin: 20mm 15mm` all work, inside
`@media print` too. Options you set always win over the stylesheet.

Headers and footers are drawn centred in the margin, in `'Helvetica, sans-serif'` at 9pt in grey
unless you say otherwise. Give `fontFamily` one of the document's own fonts to match it. Make
the margin tall enough for the text, as with any printed page.

```ts
await downloadPdf('#report', 'report.pdf', {
  page: {
    margin: { top: 48, bottom: 48, left: 40 },
    header: { left: '{title}', right: '{date}' },
    footer: 'Page {page} of {pages}',
  },
});
```

### Page breaks

Breaks follow CSS where it has an opinion and the measured geometry everywhere else:

| In your markup | Effect |
|---|---|
| `break-before: page`, `page-break-before: always`, `data-pdf-break="before"` | A new page starts at this element. |
| `break-after: page`, `page-break-after: always`, `data-pdf-break="after"` | A new page starts after this element. |
| `break-inside: avoid`, `page-break-inside: avoid`, `data-pdf-break="avoid"` | Keep this block whole if it fits on a page. |
| `break-after: avoid` | Keep this element on the same page as the line that follows it. Headings do this by default. |
| `orphans`, `widows` (per paragraph) | Not read from CSS yet: use `page.orphans` / `page.widows`. |
| `<tr>`, `<li>`, `<figure>`, small boxed cards | Kept whole automatically. |

## Rendering

The element is copied into a hidden, desktop-width frame before measuring, so the PDF never
depends on the size of the reader's window or on dark mode. Set `render: false` to draw the
element exactly as it is on screen instead.

| Option | Default | |
|---|---|---|
| `render.view` | `'desktop'` | `'desktop'` always copies the desktop layout. `'responsive'` follows the device that downloads: a phone gets the page's mobile layout (readable without zooming), anything wider gets desktop. |
| `render.phoneBreakpoint` | `767` | `'responsive'` only: screens this narrow count as a phone. |
| `render.phoneWidth` | `430` | `'responsive'` only: width of the mobile layout, in CSS px. |
| `render.viewportWidth` | `1440` | Width that responsive CSS sees. |
| `render.contentWidth` | `'auto'` | CSS px, or `'auto'` to measure the element. |
| `render.minContentWidth` / `maxContentWidth` | `900` / `1200` | Bounds for `'auto'`, so a phone still gets a desktop-width document. |
| `render.theme` | `'light'` | `'light'`, `'dark'`, or `'auto'` to keep the page's current theme. |
| `render.hide` | `'[data-pdf-hide]'` | Elements matching this are removed — buttons, toolbars, anything that only makes sense on screen. |
| `render.skip` | `'[data-pdf-skip]'` | Elements matching this, and their contents, are skipped. |
| `render.media` | `'screen'` | `'print'` applies the page's print stylesheet (`@media print`) instead, as when the browser prints. |
| `render.expandScrollAreas` | `true` | A box that scrolls on screen prints all of its content: one that scrolls down is unrolled, one with content wider than itself (a wide table) is shrunk to fit. Same-origin iframes grow to their content. `false` prints only the visible part. |

The desktop render also brings along what the user typed into form fields, ticked and chose,
what scripts drew on `<canvas>` elements, and `::before` / `::after` content (with counters).
With `render: false` the element is measured where it is, and `::before` / `::after` content
is not drawn.

## Fonts

See [fonts.md](./fonts.md) for the detail.

| Option | Default | |
|---|---|---|
| `fonts` | `'auto'` | `'auto'` reads the page's `@font-face` rules (TTF, OTF, WOFF, WOFF2; variable fonts at each weight used). Or a list of `{ family, weight?, style?, url \| bytes }`; `weight` may be a range like `'100 900'` for a variable font. |
| `fallbackFonts` | `[]` | Tried in order for characters the page's fonts lack, before the bundled font. |
| `bundledFallbackFont` | `true` | Use the bundled Noto Sans for characters nothing else can draw (covers `₹`). |
| `bundledInter` | `true` | Use the bundled Inter when text is set in Inter but the page declares no readable `@font-face` for it. |
| `rasterFallback` | `true` | Draw a word no font in the PDF can draw (emoji, Arabic, CJK, Thai in the computer's own fonts) as a high-resolution picture, with invisible text over it for copy and search. `false` draws `?`. |
| `fontkit` | auto | Override the automatically loaded fontkit. |

## Images

See [images.md](./images.md).

| Option | Default | |
|---|---|---|
| `images.pixelRatio` | `2` | Pixels kept per drawn CSS pixel. |
| `images.quality` | `0.95` | JPEG quality for photos that are reduced. |
| `images.recompressAbove` | `1.5` | Leave an image untouched unless it is more than this many times larger than needed. |
| `images.resample` | `true` | `false` embeds every image exactly as fetched. |
| `images.maxSvgShapes` | `600` | An `<svg>` is drawn as vectors up to this many shapes, and embedded as a picture past it. `Infinity` for no limit. |
| `images.maxWordPictures` | `5000` | How many words `rasterFallback` may draw as pictures. `Infinity` for no limit. |
| `images.loader` | none | Called for an image the browser will not let the page read. |

## Other

| Option | Default | |
|---|---|---|
| `links` | `true` | Make `http`, `mailto:` and `tel:` links clickable, and links to `#id` inside the document jump to that element's page. |
| `outline` | `true` | A bookmark outline in the viewer's sidebar, built from `<h1>`–`<h3>`. A number sets the deepest level (`outline: 2` for `<h1>` and `<h2>`); `false` turns it off. |
| `logWarnings` | `true` | Print `warnings` to the console. |
| `onProgress` | — | `(done) => void`, called while the page is measured with the share done from 0 to 1, ending at 1. Measuring also pauses every 30 ms so the page stays responsive. |
| `tagged` | `false` | A tagged, accessible PDF: headings, paragraphs, lists, tables and images with alt text are marked for screen readers; backgrounds, borders, headers, footers and watermarks are marked as decoration (PDF/UA, WCAG). About a fifth larger. |
| `protect` | none | Password protection, AES-256: `{ userPassword?, ownerPassword?, permissions?: { print, copy, modify, annotate } }`. Without `userPassword` anyone can open it but the permissions apply. On a server, set it in `renderLayout`'s `config`, never in the browser. |
| `flow.oversized` | `'scale'` | `'flow'` layout only: an image taller than a page is shrunk to fit (`'scale'`) or left to run off the page (`'overflow'`). |
| `flow.minFill` | `0.4` | `'flow'` layout only: the smallest fraction of a page a shrunk image may be reduced to. |

## Document properties

| Option | Default | |
|---|---|---|
| `metadata.title` | the page's `<title>` | Shown in the viewer's title bar and used by search. Also the `{title}` token. |
| `metadata.author` | none | |
| `metadata.subject` | none | |
| `metadata.keywords` | none | An array of strings. |
| `metadata.creator` | `'@kaisarsofi/html-to-pdf'` | |
| `metadata.language` | the page's `<html lang>` | A BCP 47 tag such as `'en-GB'`, read by screen readers. |

## Markup hooks

| Attribute | Effect |
|---|---|
| `data-pdf-hide` | The element is removed from the PDF. |
| `data-pdf-skip` | The element and its contents are skipped. |
| `data-pdf-break="avoid"` | Paginated mode: keep this block off a page break. CSS `break-inside: avoid` works too. |
| `data-pdf-break="before"` / `"after"` | Paginated mode: start a new page before / after this element. CSS `break-before` / `break-after: page` work too. |

## Result

```ts
const { bytes, pageCount, warnings, notes } = await generatePdf('#quote');
```

| Field | |
|---|---|
| `bytes` | `Uint8Array` of the PDF. |
| `pageCount` | Pages written. |
| `warnings` | Things that changed the output: a font that could not be embedded, images the browser blocked. Never thrown — always returned. |
| `notes` | CSS that was approximated or skipped, so you are never silently given a wrong-looking PDF. |

## Downloads

| Option | Default | |
|---|---|---|
| `download.after` | `'dialog'` | Applies to direct downloads on iPhone and iPad. `'dialog'` offers a View PDF button, `'preview'` opens the PDF in the current tab, and `'none'` skips the follow-up. |

See [iOS download troubleshooting](./troubleshooting.md#on-an-iphone-the-pdf-opens-in-a-preview-instead-of-downloading) for the Save PDF fallback and optional worker preparation.

## On a server

`openPdf`, `requestPdf`, `layoutFile` and `extractLayout` take the same options as `generatePdf`, as their
last argument. `storePdf` and `renderLayout` from `@kaisarsofi/html-to-pdf/server` write the PDF. See
[server.md](./server.md#what-the-server-can-override) for the options they add (`config` overrides, `fonts`,
[`limits`](./limits.md)).
