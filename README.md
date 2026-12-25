<div align="center">

<img src="https://raw.githubusercontent.com/kaisarsofi/html-to-pdf/main/docs/media/hero.webp" width="800" alt="Step by step: one line of code, a click on Download PDF, then a saved two-page A4 PDF with selectable text." />

<h1>@kaisarsofi/html-to-pdf</h1>

[![npm](https://img.shields.io/npm/v/@kaisarsofi/html-to-pdf?color=4f46e5)](https://www.npmjs.com/package/@kaisarsofi/html-to-pdf)
[![downloads](https://img.shields.io/npm/dm/@kaisarsofi/html-to-pdf?color=4f46e5)](https://www.npmjs.com/package/@kaisarsofi/html-to-pdf)
[![CI](https://github.com/kaisarsofi/html-to-pdf/actions/workflows/ci.yml/badge.svg)](https://github.com/kaisarsofi/html-to-pdf/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@kaisarsofi/html-to-pdf?color=4f46e5)](./LICENSE)

**Any element on your page → a real, vector PDF. In the browser, or on your server — never with headless Chrome.**

</div>

```ts
import { downloadPdf } from '@kaisarsofi/html-to-pdf';

await downloadPdf('#invoice', 'invoice.pdf');
```

That's it. The text stays selectable and searchable, your fonts and gradients survive, and a page
never ends halfway through a table row.

```sh
npm install @kaisarsofi/html-to-pdf
```

## Contents

- [Pick your setup](#pick-your-setup)
- [1. In the browser](#1-in-the-browser) — one line, no server
- [2. Made on your server](#2-made-on-your-server) — one line in the browser, one on the server
- [3. On your server, no browser at all](#3-on-your-server-no-browser-at-all) — HTML in, PDF out: invoices, quotes, statements
- [Values only the server decides](#values-only-the-server-decides) — prices, names, totals
- [Pages, headers and footers](#pages-headers-and-footers)
- [React](#react)
- [Security](#security)
- [What survives the trip](#what-survives-the-trip) · [Limits](#limits) · [Documentation](#documentation)

## Pick your setup

| You want | Browser | Server |
|---|---|---|
| A **Download PDF** button | `downloadPdf('#invoice', 'invoice.pdf')` | nothing |
| The PDF **made on your server** (to store, email, or keep a record) | `openPdf('#invoice', '/api/pdf')` | `createPdfHandler()` |
| Same, with **prices the user can't edit** | add `data-pdf-field="total"` to the element | `fields: { total: '₹12,400' }` |
| An **invoice, quote or statement from your own HTML**, with nobody's browser open | nothing | `htmlToPdf(html, { data })` from `/lite` |

Your server never runs a browser. The user's browser measures the page it has already laid out,
and your server only *writes* the PDF — a plain Node function, typically 5–150 ms and well under
150 MB of memory per document.

## 1. In the browser

```ts
import { downloadPdf, generatePdf } from '@kaisarsofi/html-to-pdf';

// Save a file
await downloadPdf('#invoice', 'invoice.pdf');

// Or get the bytes, to upload or preview
const { bytes, pageCount } = await generatePdf('#invoice');
```

Pass an element or a CSS selector. Everything else is optional:

```ts
await downloadPdf('#report', 'report.pdf', {
  page: { size: 'A4', margin: 20, footer: 'Page {page} of {pages}' },
  metadata: { title: 'Q3 report', author: 'Northwind Ltd' },
});
```

Mark anything that shouldn't be in the PDF with `data-pdf-hide` (your Download button, say).

## 2. Made on your server

**Browser** — measures the element, sends it (gzipped, usually 5–300 KB), opens the PDF:

```ts
import { openPdf } from '@kaisarsofi/html-to-pdf';

button.onclick = () => openPdf('#invoice', '/api/pdf');
```

**Server** — one line, whichever framework you use:

```ts
// Next.js — app/api/pdf/route.ts (also Hono, Bun, Deno, Cloudflare Workers, Remix, SvelteKit)
import { createPdfHandler } from '@kaisarsofi/html-to-pdf/server';

export const POST = createPdfHandler();
```

```ts
// Express, or Node's own http server — no body parser needed
import { nodePdfHandler } from '@kaisarsofi/html-to-pdf/server';

app.post('/api/pdf', nodePdfHandler());
```

```ts
// Fastify, or NestJS on Fastify
import { acceptLayouts, nodePdfHandler } from '@kaisarsofi/html-to-pdf/server';

acceptLayouts(app);                       // lets Fastify receive the measured page (up to 30 MB)
app.post('/api/pdf', nodePdfHandler());
```

The handler checks the upload, writes the PDF and sends it back. Bad or cut-off input gets a `400`, a body over
the limit a `413`, a busy server a `503` — never a crash, and never your server's error details.

### Store it and send a link instead

Add `save` and the handler answers `{ url }` instead of the file. Add `find` and an unchanged document
is written only once — the next click gets the stored file.

```ts
export const POST = createPdfHandler({
  authorize: (req) => isSignedIn(req),                              // 401 otherwise
  find: async (key) => (await bucket.exists(`pdfs/${key}.pdf`)) ? { url: bucket.url(`pdfs/${key}.pdf`) } : null,
  save: async (pdf, { key }) => {
    await bucket.put(`pdfs/${key}.pdf`, pdf.bytes);                 // S3, GCS, Firebase, R2, disk…
    return { url: bucket.url(`pdfs/${key}.pdf`), pages: pdf.pageCount };
  },
});
```

`key` is a hash of the page, the server's options and this package's version, so a different document never
gets an old file.

### Per-request options

`options` runs for each request and returns what only the server decides:

```ts
app.post('/api/invoices/:id/pdf', nodePdfHandler({
  authorize: (req) => !!req.user,
  options: async (req) => ({
    config: {
      page: { footer: 'Northwind Ltd · VAT 123456' },            // the client can't change it
      metadata: { title: `Invoice ${req.params.id}`, author: 'Northwind Ltd' },
      protect: { userPassword: req.user.dateOfBirth },            // passwords: server only
    },
    limits: { maxPages: 50 },
  }),
}));
```

### Raise or lower the limits

Safe defaults, and none of them fixed: raise, lower, or switch one off with `Infinity`.

```ts
createPdfHandler({ maxBodyBytes: 2_000_000, limits: { maxPages: 10 } });                        // small and public
createPdfHandler({ maxBodyBytes: 200_000_000, limits: { maxPages: 20_000, maxPrims: Infinity } }); // long, internal
```

An error names the limit it met. All of them, with their defaults: [limits.md](./docs/limits.md).

Prefer to write it yourself? `renderLayout(body)` returns `{ bytes, pageCount, warnings }`:

```ts
import { renderLayout } from '@kaisarsofi/html-to-pdf/server';

const { bytes } = await renderLayout(await request.arrayBuffer());
```

## 3. On your server, no browser at all

For documents you write yourself, `/lite` lays out HTML and everyday CSS on its own:

```ts
import { htmlToPdf } from '@kaisarsofi/html-to-pdf/lite';

const { bytes } = await htmlToPdf(
  `<h1>Invoice {{number}}</h1>
   <table style="width:100%">
     {{#each items}}<tr><td>{{name}}</td><td align="right">{{price}}</td></tr>{{/each}}
   </table>`,
  {
    data: { number: 42, items: [{ name: 'Design', price: '₹12,400' }] },
    page: { footer: 'Page {page} of {pages}' },
  },
);
```

Tables, flexbox, grid, lists, images, SVG, gradients, shadows, web fonts, page breaks and repeating
table headers work. Positioned elements, transforms and page JavaScript don't; for those, use the
setups above. The full list, and ready-made invoice,
quote, statement and itinerary templates, are in [lite.md](./docs/lite.md).

## Values only the server decides

The page arrives from the user's browser, so a user could edit it in DevTools before clicking. For an
invoice, a quote or a ticket, mark the values that matter and let the server write them:

```html
<td data-pdf-field="total" style="text-align: right">₹12,400.00</td>
<span data-pdf-field="customer">Asha Khan</span>
```

```ts
createPdfHandler({
  options: async (req) => {
    const invoice = await db.invoices.find(idFrom(req));
    return { fields: { total: invoice.totalFormatted, customer: invoice.customerName } };
  },
});
```

Whatever the browser sent for those elements is thrown away. The server's value is drawn in the
same font, colour and place, aligned as the element's text was (left, centre or right), and
shrunk slightly if it would not fit. If a field is missing from the page — someone deleted it — the
request is refused with a `400`.

Fields protect the values you name. The rest of the page is still the user's own rendering, so
keep anything you will rely on later in a field, or in the server-set `header`, `footer` or
`watermark`.

## Pages, headers and footers

<div align="center">
<img src="https://raw.githubusercontent.com/kaisarsofi/html-to-pdf/main/docs/media/modes.webp" width="800" alt="The same invoice as two A4 pages and as one continuous page, side by side." />
</div>

```ts
await downloadPdf('#statement', 'statement.pdf');                             // A4 pages (default)
await downloadPdf('#statement', 'statement.pdf', { page: { mode: 'continuous' } }); // one long page

await downloadPdf('#report', 'report.pdf', {
  page: {
    header: { left: '{title}', right: '{date}' },
    footer: 'Page {page} of {pages}',
    watermark: 'DRAFT',
  },
});
```

- A page ends where no line, row, image or card is crossing it.
- A long table repeats its `<thead>` on every page it continues on.
- A heading never sits alone at the foot of a page; no paragraph leaves a single line behind.
- CSS `break-before: page`, `break-after: page` and `break-inside: avoid` work, and so does `@page`.
- Links to `#section` jump to the right page; headings become the PDF's bookmarks.

`previewPageBreaks('#report')` draws the page breaks on the live page while you tune a layout.

A long document? `onProgress` reports how far measuring has got, and the page stays responsive meanwhile:

```ts
await openPdf('#report', '/api/pdf', { onProgress: (done) => (bar.value = done) });
```

## React

```tsx
import { PdfButton } from '@kaisarsofi/html-to-pdf/react';

<PdfButton target="#invoice" filename="invoice.pdf" busyLabel="Preparing…">Download PDF</PdfButton>
```

`usePdf()` gives you a `ref`, `download()`, `open(url)` for server-made PDFs, and `busy` / `error`
state for your own button:

```tsx
import { usePdf } from '@kaisarsofi/html-to-pdf/react-lazy'; // loads the library on first click

function Invoice({ id }) {
  const pdf = usePdf();
  return (
    <>
      <div ref={pdf.ref}>…</div>
      <button onClick={() => pdf.open(`/api/invoices/${id}/pdf`)} disabled={pdf.busy}>PDF</button>
    </>
  );
}
```

Nothing touches `document` at import time, so it is safe in Next.js and other SSR frameworks. See
[frameworks](./docs/frameworks.md) for Next.js, Vue and plain HTML.

## Security

What a browser sends is untrusted, and the server side treats it that way:

- **Validated before use.** Unknown drawing types, non-finite numbers, unbalanced scopes and
  unknown versions are refused with `LayoutError` (→ `400`).
- **No network, no file system.** The server never fetches a URL from the upload; images and fonts
  arrive as bytes.
- **The browser can't pick server options.** Only page setup, links, outline, metadata and
  tagging come from the upload. Passwords (`protect`), fonts and limits are the server's.
- **Bounded.** Caps on body size (30 MB), unpacked size (50 MB), drawing operations, pages, images,
  image pixels (so a tiny PNG can't claim to be 20000 × 20000) and fonts. The handler also limits
  how many PDFs are written at once (default 4) and queues the rest. [All of them can be changed](./docs/limits.md),
  by the server only.
- **Safe links only:** `http`, `https`, `mailto`, `tel`.
- **Errors don't leak.** A failure answers `500 "The PDF could not be made."`; your `onError` gets the details.

You still need to put the route behind your login (`authorize`), and to use [fields](#values-only-the-server-decides)
for values that must be right. Details in [server.md](./docs/server.md#the-layout-is-untrusted-input).

## What survives the trip

Selectable text in your own fonts (WOFF2 and variable fonts too) · backgrounds, gradients, borders
and rounded corners · images, SVG, `<canvas>` and WebGL charts · form fields as filled in · list
markers, `::before` / `::after` and counters · clickable links · `transform`, `clip-path`,
`box-shadow` · any script and emoji · vertical writing, small caps, `text-shadow` · same-origin
iframes · tagged, accessible PDF · passwords and watermarks · print stylesheets.

Anything only approximated comes back in `notes`; anything that changed the output (a font that
couldn't be embedded, a blocked image) in `warnings`.

## Limits

- An exact copy of a page needs a browser to measure it: the user's, or — for PDFs your server starts
  with no user — a Playwright or Puppeteer page with `pdfFromPage()` from `/headless`. `/lite` needs
  none, and knows [less CSS](./docs/lite.md#what-it-supports).
- Skipped: inset shadows, `clip-path: url()`, `backdrop-filter`. Approximated: radial and conic gradients.
- An `<iframe>` from another site can't be read and stays blank; images from another site need CORS
  headers ([images](./docs/images.md)).
- About 240 KB gzipped loads before the first PDF (`/react-lazy`: about 2 KB until first use).

## Documentation

| | |
|---|---|
| [Recipes](./docs/recipes.md) | Complete setups: download, store, email, WhatsApp, reports, NestJS |
| [Server](./docs/server.md) | The handler, fields, storing, limits and security in full |
| [Limits](./docs/limits.md) | Every limit, its default, and how to raise, lower or switch it off |
| [Lite](./docs/lite.md) | HTML to PDF with no browser: templates, the CSS it knows, fonts |
| [Configuration](./docs/configuration.md) | Every option and its default |
| [Frameworks](./docs/frameworks.md) | React, Next.js (and `next/font`), Vue, plain HTML |
| [Fonts](./docs/fonts.md) · [Images](./docs/images.md) | Web fonts, scripts and emoji; the cross-origin problem |
| [How it works](./docs/how-it-works.md) | The four passes, and which run on a server |
| [Troubleshooting](./docs/troubleshooting.md) | Failure modes, in the order people hit them |
| [Comparison](./docs/comparison.md) · [Migrating](./docs/migrating.md) | Against html2pdf.js and Puppeteer, measured; moving over |

Run the examples with `npm run build && python3 scripts/serve.py` and open
<http://localhost:4173/examples/>. `npm run test:all` runs the unit and browser tests.

## License

[MIT](./LICENSE) © Kaisar Sofi. Bundled font licences in [`NOTICE`](./NOTICE).
