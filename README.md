<div align="center">

<img src="https://raw.githubusercontent.com/kaisarsofi/html-to-pdf/main/docs/media/hero.webp" width="800" alt="Step by step: one line of code, a click on Download PDF, then a saved two-page A4 PDF with selectable text." />

<h1>@kaisarsofi/html-to-pdf</h1>

[![npm](https://img.shields.io/npm/v/@kaisarsofi/html-to-pdf?color=4f46e5)](https://www.npmjs.com/package/@kaisarsofi/html-to-pdf)
[![downloads](https://img.shields.io/npm/dm/@kaisarsofi/html-to-pdf?color=4f46e5)](https://www.npmjs.com/package/@kaisarsofi/html-to-pdf)
[![CI](https://github.com/kaisarsofi/html-to-pdf/actions/workflows/ci.yml/badge.svg)](https://github.com/kaisarsofi/html-to-pdf/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@kaisarsofi/html-to-pdf?color=4f46e5)](./LICENSE)

</div>

Turn any element already on your page into a real PDF, in the browser. It measures the layout
your browser has **already produced**, then draws it with `pdf-lib` — so the text stays
selectable and searchable, your fonts and gradients survive, and a page never ends halfway
through a table row. No headless Chrome, no server, no screenshots. When you do want the PDF
made on your server, the browser measures and your server writes it, still without Chrome.

```ts
import { downloadPdf } from '@kaisarsofi/html-to-pdf';

await downloadPdf('#invoice', 'invoice.pdf');
```

That is the whole integration. Pass an element or a CSS selector; everything else is optional.

## Install

```sh
npm install @kaisarsofi/html-to-pdf
```

## Why not html2canvas or Puppeteer

|  | What goes wrong |
|---|---|
| **`html2canvas` + `jsPDF`** | Rasterises the element and slices it at fixed heights. The slice is blind, so it cuts through a line of text or a table row, and the output is a *picture* — unsearchable, and blurry when zoomed or printed. |
| **Puppeteer / `window.print()`** | Paginates with an algorithm you cannot inspect or steer, with [long](https://github.com/puppeteer/puppeteer/issues/6951)-[standing](https://github.com/puppeteer/puppeteer/issues/6366) layout bugs — and Puppeteer needs a headless browser to run and pay for. |

## Page modes

<div align="center">
<img src="https://raw.githubusercontent.com/kaisarsofi/html-to-pdf/main/docs/media/modes.webp" width="800" alt="The same invoice as two A4 pages and as one continuous page, side by side." />
</div>

```ts
await downloadPdf('#statement', 'statement.pdf');                      // A4 pages (default)
await downloadPdf('#statement', 'x.pdf', { page: { mode: 'continuous' } });  // one long page
```

Breaks are chosen from the measured geometry: a page ends where no line, row, image or card is
crossing it, and only closes when the next piece genuinely will not fit — so there is no
unexplained white space either. `'continuous'` makes a single page exactly as tall as the
document, for something only ever read on a screen.

## Paged like a printed document

```ts
await downloadPdf('#report', 'report.pdf', {
  page: {
    header: { left: '{title}', right: '{date}' },
    footer: 'Page {page} of {pages}',
  },
  metadata: { author: 'Northwind Ltd' },
});
```

- Headers and footers with page numbers, in every page's margin.
- A long table repeats its `<thead>` at the top of each page it continues on.
- A heading never sits alone at the foot of a page; it moves on with the line it introduces.
- No paragraph leaves a single line behind at the foot of a page or carries one alone to the next
  (orphans and widows, 2 lines by default).
- Page size and margins come from your stylesheet's `@page` rule when you don't set them.
- CSS `break-before: page` and `break-after: page` start a new page, `break-inside: avoid` keeps a
  block whole.
- Links to `#section` jump to the right page; headings become the PDF's bookmark outline; the
  title, author and language are set for viewers, search and screen readers.

While you tune a layout, `previewPageBreaks('#report')` draws where each page will break on the
live page, so you can see the effect of a `break-before` without downloading a PDF.

### React

```tsx
import { PdfButton } from '@kaisarsofi/html-to-pdf/react';

<PdfButton target="#invoice" filename="invoice.pdf" busyLabel="Preparing…">Download PDF</PdfButton>
```

`usePdf()` gives you a `ref`, `download()`, `generate()`, `open()` (a PDF your server writes) and
`busy` / `error` state for your own button. Import from `/react-lazy` instead to load the library
only when someone makes a PDF: about 2 KB with the page instead of 230 KB. See [frameworks](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/frameworks.md#react).

## On a server

Measure in the user's browser, write the PDF on your server: no Chromium to run or pay for.

```ts
// Browser: measures the invoice, sends it, and opens the PDF your server stored
import { openPdf } from '@kaisarsofi/html-to-pdf';

button.onclick = () => openPdf('#invoice', '/api/invoices/42/pdf');
```

```ts
// Server: Node, serverless or edge
import { storePdf } from '@kaisarsofi/html-to-pdf/server';

export async function POST(request: Request) {
  const { stored } = await storePdf(await request.arrayBuffer(), {
    title: 'INV-42',
    find: (key) => bucket.linkTo(`invoices/${key}.pdf`),               // your storage
    save: (key, { bytes }) => bucket.put(`invoices/${key}.pdf`, bytes), // returns the link
  });
  return Response.json({ url: stored });
}
```

An unchanged document is written once: the next click gets the stored file. To email the PDF or stream it
back instead, `renderLayout(body)` gives you its bytes.

The page is validated before rendering, can't make your server fetch anything, and gives the
same PDF `generatePdf` would. For PDFs your server starts on its own (a nightly report, a
webhook), `pdfFromPage()` from `/headless` measures in a Playwright or Puppeteer page you
provide. See [server.md](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/server.md).

## What people build with it

Each of these is a complete setup in [recipes](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/recipes.md):

- [A download button](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/recipes.md#a-download-button) on an invoice, ticket or report
- [An invoice with a permanent link](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/recipes.md#an-invoice-with-a-permanent-link), written and stored by your server
- [A quote emailed](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/recipes.md#email-a-quote-with-the-pdf-attached) with the PDF attached
- [A PDF sent on WhatsApp](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/recipes.md#send-it-on-whatsapp-or-share-it) or from a phone's share menu
- [A draft with a watermark, or a statement with a password](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/recipes.md#a-draft-watermark-or-a-password)
- [A nightly report](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/recipes.md#a-nightly-report-with-no-user) with no user there

## Works where you work

```tsx
// React, Next.js ('use client'), Vue — call it from an event handler
const ref = useRef<HTMLDivElement>(null);
<button onClick={() => downloadPdf(ref.current!, 'report.pdf')} data-pdf-hide>Download</button>
```

Nothing touches `document` at import time, so importing during SSR is safe — only the *call*
needs a browser. See [frameworks](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/frameworks.md).

On iPhone and iPad, `downloadPdf` uses a bundled service worker to save the PDF to Downloads.
If the worker is unavailable, it shows a **Save PDF** button. After a direct download,
`download.after` controls whether to offer a **View PDF** button, open the PDF in the
current tab, or skip the follow-up. See [iOS download troubleshooting](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/troubleshooting.md#on-an-iphone-the-pdf-opens-in-a-preview-instead-of-downloading).

## What survives the trip

Selectable text in your own fonts, WOFF2 and variable fonts included · backgrounds, gradients,
borders and rounded corners · images, SVG and `<canvas>` charts · form fields as filled in ·
list bullets and numbers, `::before` / `::after` content and counters · clickable `http` /
`mailto:` / `tel:` links · `transform`, `clip-path` and `box-shadow` · any script and emoji
(words no font has are drawn by the browser, and still copy and search) · vertical writing,
small caps and `text-shadow` · same-origin iframes · WebGL charts and maps · tagged, accessible PDF · password protection
and watermarks · print stylesheets · `₹` and friends
without installing a font.

Anything that could only be approximated comes back in `notes`, and anything that changed the
output — a font that could not be embedded, an image the browser blocked — comes back in
`warnings`.

```ts
const { bytes, pageCount, warnings, notes } = await generatePdf('#invoice');
```

## Documentation

| | |
|---|---|
| [Recipes](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/recipes.md) | Complete setups: download, store, email, WhatsApp, reports, NestJS |
| [Configuration](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/configuration.md) | Every option and its default |
| [Server](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/server.md) | Writing the PDF on your server, and server-started PDFs |
| [Frameworks](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/frameworks.md) | React, Next.js (and `next/font`), Vue, plain HTML |
| [Fonts](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/fonts.md) | Web fonts (WOFF2 and variable included), scripts and emoji |
| [Images](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/images.md) | The cross-origin problem, and both ways out |
| [How it works](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/how-it-works.md) | The four passes, and which of them run on a server |
| [Troubleshooting](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/troubleshooting.md) | Failure modes, in the order people hit them |
| [Comparison](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/comparison.md) | Measured against html2pdf.js and Chrome's `page.pdf()` on the examples |
| [Migrating](https://github.com/kaisarsofi/html-to-pdf/blob/main/docs/migrating.md) | From html2pdf.js and from Puppeteer's `page.pdf()`, option by option |

Run the examples with `npm run build && python3 scripts/serve.py`, then open
<http://localhost:4173/examples/>. `npm run test:all` runs the unit tests and the browser tests
(every example through the real library in Chromium; run `npx playwright install chromium` once).
Plans are in [ROADMAP.md](./ROADMAP.md).

## Limits

Measuring needs a browser: the user's, or a headless page for server-started PDFs. Inset shadows,
`clip-path: url()`, `calc()` / `var()` shapes and `backdrop-filter` are skipped; radial and
conic gradients are approximated. An `<iframe>` from another site cannot be read by any script
and stays blank, and a WebGL canvas that draws only once (no animation loop) needs
`preserveDrawingBuffer: true`. In a bundled app, about 230 KB gzipped loads
before the first PDF (checked in CI); fontkit and the
bundled Inter and Noto Sans fonts load only when a PDF needs them. The npm package is about 1.7 MB
compressed, almost all of it those fonts.

## License

[MIT](./LICENSE) © Kaisar Sofi. Bundled font licences in [`NOTICE`](./NOTICE).
