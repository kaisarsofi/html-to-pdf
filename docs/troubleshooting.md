# Troubleshooting

[Docs](./README.md) › Troubleshooting

## The text is not in my font

The PDF embeds the fonts the page declares with `@font-face` (TTF, OTF, WOFF, WOFF2, variable
or not). If text still comes out in Helvetica, the rule could not be read: it is in a
stylesheet on another origin (Google Fonts) loaded without `crossorigin`. Add
`crossorigin="anonymous"` to the `<link>`, or pass the font in `fonts`. See
[fonts.md](./fonts.md).

**On this page:** [The text is not in my font](#the-text-is-not-in-my-font) ·
[Some words are pictures](#some-words-are-pictures) ·
[Some images are missing](#some-images-are-missing) ·
[The PDF does not look like my screen](#the-pdf-does-not-look-like-my-screen) ·
[An iframe or a WebGL canvas is blank](#an-iframe-or-a-webgl-canvas-is-blank) ·
["The element has no size"](#the-element-has-no-size) ·
[I want one long page instead of A4 pages](#i-want-one-long-page-instead-of-a4-pages) ·
[A very long continuous PDF scrolls jerkily](#a-very-long-continuous-pdf-scrolls-jerkily) ·
[It fails during server-side rendering](#it-fails-during-server-side-rendering) ·
[The server says "invalid layout"](#the-server-says-invalid-layout) ·
[The stored PDF is an old one](#the-stored-pdf-is-an-old-one) ·
[The server answers 413 or 415](#the-server-answers-413-or-415) ·
[The new tab does not open](#the-new-tab-does-not-open) ·
[A heading or table header ended up alone at the bottom of a page](#a-heading-or-table-header-ended-up-alone-at-the-bottom-of-a-page) ·
[Buttons and toolbars appear in the PDF](#buttons-and-toolbars-appear-in-the-pdf) ·
[On an iPhone the PDF opens in a preview instead of downloading](#on-an-iphone-the-pdf-opens-in-a-preview-instead-of-downloading)

## Some words are pictures

Words in a script no embedded font has (Arabic, Chinese, emoji, …) are drawn by the browser
as pictures with invisible text over them, so they still copy and search. For real text, pass
a font with those characters in `fallbackFonts`.

## Some images are missing

The browser blocked reading their bytes because the host sends no CORS headers. `warnings`
names the host. Fix it on the host, or pass `images.loader` — see [images.md](./images.md).

## The PDF does not look like my screen

Check these in order:

1. **Dark mode.** The default forces the light theme. Use `render: { theme: 'auto' }` to keep
   whatever the page is showing.
2. **Width.** The default lays the element out at a 1440px viewport and a 900–1200px content
   width, so a phone still gets a desktop-looking document. Set `render.contentWidth` to pin
   it, or `render: false` to copy the element exactly as it is on screen.
3. **Approximated CSS.** `result.notes` lists anything that could not be drawn exactly:
   inset shadows, `clip-path: url()` / `path()`, shapes using `calc()` / `var()`,
   `backdrop-filter`. Radial and conic gradients are approximated. With `render: false`,
   `::before` / `::after` content is not drawn (it is in the default desktop render).

## An iframe or a WebGL canvas is blank

An `<iframe>` showing another site (a YouTube or map embed) cannot be read by any script on
your page, so it cannot be copied; `notes` says so. Put the content in the page, or use a
same-origin frame, which prints in full.

A WebGL canvas (three.js, deck.gl, a map) keeps its pixels only while it is being drawn. One
that redraws every frame is copied automatically. One that draws once and stops reads as blank:
create its context with `preserveDrawingBuffer: true` (in three.js,
`new WebGLRenderer({ preserveDrawingBuffer: true })`).

## "The element has no size"

The element must be in the document when you call: an unmounted component, or a `ref` read
before it mounts, has no layout to copy. Call it from an event handler, not during render. A
template hidden with `display: none` is fine in the default desktop render (it is shown in the
copy); with `render: false` it has no layout and fails.

## I want one long page instead of A4 pages

The default is `page.mode: 'paginated'` — regular A4 pages. For a single page exactly as tall
as the document, use `page: { mode: 'continuous' }`. That mode also drops the page margin to
zero, since a margin around one document-sized page reads as a border rather than padding.

## A very long continuous PDF scrolls jerkily

Some viewers draw a single very long page in one go. In `'continuous'` mode, set
`page.maxHeight` (try `1600`) to split it into several tall pages, which are drawn lazily. A
document past the PDF page-size limit (about 19,200 CSS px) falls back automatically.

## It fails during server-side rendering

`generatePdf`, `downloadPdf` and `extractLayout` measure a real layout, so they need a
browser. Importing them on the server is safe, since nothing touches `document` at import time,
but calling them there is not. Call them from an event handler in a client component. See
[frameworks.md](./frameworks.md).

To make the PDF on your server, call `openPdf()` or `requestPdf()` in the browser and write it on
the server with `storePdf()` or `renderLayout()` from `@kaisarsofi/html-to-pdf/server`. For PDFs your server
starts on its own, use `pdfFromPage()` from `@kaisarsofi/html-to-pdf/headless`. See
[server.md](./server.md).

## The server says "invalid layout"

`renderLayout` refuses a layout that is malformed, over a size limit, or made by a different
version of the package. The message names the problem, and for a size limit the option that raises it:
see [limits.md](./limits.md). "The upload is incomplete or damaged" means the body was cut off on its way,
often by a proxy. Keep the browser and server on the same release.

## The stored PDF is an old one

`storePdf` and the handlers' `find` look a PDF up by the page, the options and this package's version. After a
change to the package itself without a new version, the stored file is still found. See
[server.md](./server.md#the-ready-made-endpoint).

## The server answers 413 or 415

It turned the page away before your code ran: bodies over a small limit (413) or of an unknown content
type (415). Fastify and NestJS on Fastify: call `acceptLayouts(fastify)` once. Express:
`express.raw({ type: LAYOUT_CONTENT_TYPE, limit: '30mb' })` on the route. Some hosts have a limit of their
own that no setting here can raise.

## The new tab does not open

Browsers only open a tab straight from a click. Call `openPdf()` (or `pdf.open()`) as the first thing in
the click handler, with nothing awaited before it. It still returns the link, to show if the tab was blocked.

## A heading or table header ended up alone at the bottom of a page

That no longer happens by default: headings, `<thead>` and anything with `break-after: avoid` move
to the next page with the line that follows them. If a document relies on the old behaviour,
set `page.keepHeadingsWithNext: false`.

## Buttons and toolbars appear in the PDF

Mark them `data-pdf-hide`.

## On an iPhone the PDF opens in a preview instead of downloading

Safari on iPhone and iPad only saves a file when the download starts from a tap, and a PDF
takes longer to build than a tap stays valid. A plain link click after the wait opens Safari's
PDF viewer instead.

`downloadPdf` handles this for you, with no setup. On iOS it starts the download at the tap
through a small service worker that ships inside the package, then streams the PDF into it when
it is ready, so the file is saved straight to Files. Your bundler (Next.js, Vite, webpack 5)
picks the worker up on its own, through the standard `new URL('./worker.js', import.meta.url)`
pattern.

If the worker cannot run (a page that is not HTTPS, a strict Content-Security-Policy, a private
tab, an in-app browser such as Instagram or WhatsApp), a small "Your PDF is ready" box with a
**Save PDF** button appears, and that second tap saves the file. Nothing for you to build.

For direct downloads, use `download.after` to choose what the page does after sending the PDF to the download worker.

```ts
await downloadPdf(el, 'quote.pdf', { download: { after: 'dialog' } });  // default
await downloadPdf(el, 'quote.pdf', { download: { after: 'preview' } });
await downloadPdf(el, 'quote.pdf', { download: { after: 'none' } });
```

- `'dialog'` (default): a small "Your PDF is ready" box with a **View PDF** button that opens the PDF
  in a new tab.
- `'preview'`: goes straight to the PDF in the current tab. The back button returns to your page.
  Tap the system "Download" prompt right away, because leaving the page before it is confirmed
  cancels the download. (A new tab cannot be opened here: the PDF is built long after the tap, so the
  browser would block it.)
- `'none'`: nothing more.

After you confirm the download and it finishes, the file appears in Downloads.

Two optional things:

- Call `prepareDownloads()` early (for example when the page that has the download button
  opens). It registers the worker ahead of time. Without it the worker is registered at the first
  tap, which is usually fast enough to still start a direct download, but on a slow connection that
  first tap can show the Save PDF box instead.
- With a strict Content-Security-Policy, allow `worker-src 'self'` to get the direct download.
