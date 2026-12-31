# PDFs on a server

[Docs](./README.md) › Server

The library makes a PDF in two halves:

1. **Measure**: read where the browser put every word, box and image. This needs a real layout
   engine, so it runs in a browser.
2. **Write**: choose the page breaks and draw the pages with `pdf-lib`. This is plain
   JavaScript with no DOM and no network, so it runs anywhere.

`generatePdf` does both in the browser. The two halves are also available separately, so the
PDF can be written on your server. Pick by who starts the PDF:

| Who starts it | Use | Browser on the server? | Output |
|---|---|---|---|
| A user, by clicking | `openPdf()` or `requestPdf()` in their browser, `storePdf()` or `renderLayout()` on your server | No | Exactly what `generatePdf` makes |
| Your server (cron, webhook, email) | `pdfFromPage()` with a Playwright or Puppeteer page | Yes, for measuring only | Exactly what `generatePdf` makes |
| A user, and you only need to store the file | `generatePdf()` in their browser, then upload the bytes to a pre-signed URL | No | The same; your server never touches it |

There is also [lite](./lite.md): HTML and simple CSS to PDF on the server with no browser at either
end, for invoices and the like. It has its own, smaller layout engine; the rest of this page is about
exact copies.

All three above produce the same PDF because the writing code is the same in each.

**On this page:** [A user clicks: the browser measures, the server writes](#a-user-clicks-the-browser-measures-the-server-writes) ·
[Your server starts it: a headless page measures](#your-server-starts-it-a-headless-page-measures) ·
[Only storing the file](#only-storing-the-file) ·
[The layout format](#the-layout-format)

## A user clicks: the browser measures, the server writes

The user's browser has already laid the page out, so it measures and sends the result, the *layout*.
Your server writes the PDF with no browser, which makes this the cheapest way to make PDFs on a
server: a Node function and no Chromium.

```ts
// Browser
import { openPdf } from '@kaisarsofi/html-to-pdf';

button.onclick = () => openPdf('#invoice', '/api/invoices/42/pdf');
```

```ts
// Server: the ready-made endpoint, in a Next.js route handler
import { createPdfHandler } from '@kaisarsofi/html-to-pdf/server';

export const POST = createPdfHandler();
```

That answers with the PDF itself. [The ready-made endpoint](#the-ready-made-endpoint) below stores it
and answers a link instead, checks who is asking, and sets values the user must not change. To write
the route yourself:

```ts
// Server: the same by hand; any framework that gives you the body's bytes
import { LayoutError, storePdf } from '@kaisarsofi/html-to-pdf/server';

export async function POST(request: Request) {
  try {
    const { stored } = await storePdf(await request.arrayBuffer(), {
      title: 'INV-42',
      find: (key) => bucket.linkTo(`invoices/${key}.pdf`),
      save: (key, { bytes }) => bucket.put(`invoices/${key}.pdf`, bytes),
    });
    return Response.json({ url: stored });
  } catch (error) {
    if (error instanceof LayoutError) return new Response('Invalid page', { status: 400 });
    throw error;
  }
}
```

[recipes.md](./recipes.md) has this with a real bucket, and versions that email the PDF, return it
without storing it, or run in NestJS, Fastify and Express.

### In the browser

| Function | Gives you |
|---|---|
| `openPdf(element, to, config?)` | Shows the PDF in a new tab, and returns the server's answer. Call it straight from a click. |
| `requestPdf(element, to, config?)` | The server's answer: its JSON, or `{ url }` with a `blob:` link when it answered with the PDF itself. An error status throws `PdfRequestError`, with `status` and `response`. |
| `layoutFile(element, config?)` | The measured page as a `File`, to send whenever you like. |
| `extractLayout` + `packLayout` | The same in two steps: the layout as JSON, then gzipped bytes. |

`to` is a URL to POST to, or a function that sends the `File` your own way (a token, axios). In React,
`usePdf()` has `open(to)` and `request(to)`.

If a tab was blocked, `openPdf` still returns the link, so you can show it.

### On the server

| Function | Does |
|---|---|
| `renderLayout(body, options?)` | Writes the PDF and returns its bytes. |
| `storePdf(body, { title, find, save, … })` | Writes and stores it once. An unchanged page returns what `find` finds. Takes `renderLayout`'s options too. |
| `pdfKey(body, ...parts)` | The name `storePdf` gives a PDF: 64 hex characters, the same for the same page, `parts` and package version. |
| `pdfFileName(title, fallback?, maxLength?)` | A file name safe in any path or header, of at most 100 characters before `.pdf` unless you say otherwise. |
| `acceptLayouts(fastify, maxBytes?)` | Lets Fastify, or NestJS on Fastify, receive layouts. Default limit 30 MB; `Infinity` for none. |
| `LAYOUT_CONTENT_TYPE` | What layouts are sent as, for a body parser: `express.raw({ type: LAYOUT_CONTENT_TYPE, limit: '30mb' })`. |

### The ready-made endpoint

`createPdfHandler(options)` gives a `(request: Request) => Promise<Response>` for runtimes with web
requests (Next.js, Hono, Bun, Deno, Workers, Remix, SvelteKit, Astro). `nodePdfHandler(options)` gives
a `(req, res)` handler for Express, Node's `http`, Fastify and NestJS. It reads the body itself, or
uses one a parser already read (`express.raw`, Fastify after `acceptLayouts(app)`).

```ts
import type { Request } from 'express';
import { nodePdfHandler } from '@kaisarsofi/html-to-pdf/server';

type InvoiceRequest = Request & { user?: { id: string } }; // `user` is what your login adds

app.post('/api/invoices/:id/pdf', nodePdfHandler<InvoiceRequest>({
  authorize: (req) => !!req.user,
  options: async (req) => {
    const invoice = await db.invoices.find(req.params.id);
    return {
      fields: { total: invoice.totalFormatted, customer: invoice.customerName },
      config: { metadata: { title: `Invoice ${invoice.number}` } },
    };
  },
  find: async (key) => bucket.linkIfExists(`invoices/${key}.pdf`),
  save: async (pdf, { key }) => ({ url: await bucket.put(`invoices/${key}.pdf`, pdf.bytes) }),
  onError: (error) => logger.error(error),
}));
```

| Option | Default | Does |
|---|---|---|
| `authorize(request)` | everyone | Return false to answer `401`. Checked before the body is read. |
| `options(request)` | `{}` | `renderLayout`'s options for this request: `fields`, `config` (footer, metadata, `protect`), `limits`, `fonts`. |
| `limits` | [defaults](./limits.md) | How much a page may ask for, on every request. `limits` from `options(request)` win, one by one. |
| `save(pdf, { key, request })` | — | Store the PDF and return `{ url, … }`. The answer is that JSON instead of the PDF. |
| `find(key, { request })` | — | The stored PDF for this key, to answer without writing it again. |
| `filename` | `"document.pdf"` | The download's name when the PDF itself is sent back. A string or a function of the request. |
| `maxBodyBytes` | 30 MB | Larger bodies get `413`. `Infinity` for no limit. |
| `pool` | shared threads | Where PDFs are written: on [worker threads](#worker-threads) unless `false`. Or a pool of your own. |
| `concurrency` | 4 | PDFs written at once. With a `pool` of your own, as many as it has threads. |
| `maxQueue` | 64 | Requests waiting for a turn; past it the answer is `503`. With a `pool` of your own, set `maxQueue` there. |
| `onError(error, request)` | — | Told about every failure that isn't the client's fault. The client only sees `500 "The PDF could not be made."`. |

The answers: `200` with the PDF (`application/pdf`, an `x-pdf-pages` header) or your `save` JSON; `400`
for a body that isn't a valid layout, was cut off on the way, is over one of the `limits` or lacks a required field; `401`; `405` for a method other than
POST; `413`; `503`; `500`. Every error answers `{ "error": "…" }`. `key` is a SHA-256 of the body, the
`fields`, the `config` and the package version, so two different documents never share a stored file.

For a framework neither form fits, `createPdfResponder(options)` gives `respond(bodyBytes, request)`,
returning `{ status, headers, body }` to send however you like.

### Values only the server decides

Mark an element with `data-pdf-field="name"` (letters, digits, `_`, `-`, `.`) and pass
`fields: { name: value }` to `renderLayout`, `storePdf` or the handler's `options`:

```html
<td data-pdf-field="total" style="text-align: right">₹12,400.00</td>
```

```ts
await renderLayout(body, { fields: { total: invoice.totalFormatted } });
```

- The words the browser sent for that element, including its pictures of them (emoji, text
  shadows), are dropped. The value is drawn as one line in the style of the element's first word,
  aligned in the element's content box as its `text-align` says, and shrunk to as little as 60%
  if it would not fit.
- A field you pass that the page doesn't have, because someone removed it, throws `LayoutError`
  (`400` from the handler). Pass `requireFields: false` to allow it.
- An element may appear more than once (a total in the summary and in the table); each copy gets the value.
- A field inside another field belongs to the inner one.

Fields make the values you name right. The rest of the page is still what the user's browser drew, so it
can be drawn over them: see [untrusted input](#the-layout-is-untrusted-input).

**About `storePdf`:**

- The key covers the page, `title`, `fields`, `config`, `ignoreLayoutConfig` and this package's version, so a
  changed total or a draft watermark is a new file. If you vary `fonts` or other options between calls, put what
  varies in the path you store under.
- Two clicks at the same moment can both find nothing and both save. They save the same document under the same
  key, so let the second overwrite the first or be ignored.
- **The same version returns the same stored file.** The key includes this package's version, not its code. If you
  patch the package, build it yourself, or change your own `fonts`, documents already stored are returned as they
  were until the version changes. Raise the version, or put a revision of your own in the path or the key:
  `pdfKey(body, title, 'r2')`.
- It never deletes. An edited document gets a new key, and links to the old one keep working.

### Speed and size

Writing the nine example documents (one to three pages each)
took 4–182 ms each in Node 22 on an Apple-silicon laptop. Their layouts were 25–182 KB of JSON,
4–38 KB gzipped, plus the bytes of any web font the page uses (Inter is ~160 KB, which the server
can supply instead: see `fonts` below). A 5000-row table is 4.4 MB of JSON and 308 KB packed.

`renderLayout` takes the request body's bytes as they are, packed or not.
Unpacking stops at `limits.maxLayoutBytes` (50 MB), so a small upload cannot expand without limit.
On Node the PDF is compressed with Node's own zlib, which is several times faster. A font file is
parsed once and kept (up to 64 MB of them, the longest unused dropped first), so later PDFs in the
same font are written faster.

Only the font files for scripts in the measured text, header, footer, watermark and title are sent.
If the server adds text in another script (a Cyrillic footer on an English page, say), pass a font
for it in `fonts`; otherwise the bundled Unicode font draws it.

The layout carries everything the PDF needs. Images are fetched and sized in the browser, which
can read them, and their bytes go inside the layout. The fonts the document actually uses go
the same way. The server requests nothing.

`/server` needs nothing of Node's and never touches the DOM, so the same code runs in Node 18+,
Bun, Deno, AWS Lambda, Vercel and Netlify functions, and edge runtimes such as Cloudflare
Workers.

### Worker threads

Writing a PDF is calculation, and `await` does not change that: a thread that writes one does nothing else. So
on Node the package writes PDFs on worker threads, and your server goes on answering. There is nothing to set
up. Four PDFs of 10,000 table rows each, asked for at once (Node 22, Apple M4 Pro):

| | `pool: false` | Default |
|---|---|---|
| All four written | 1.7 s | 0.6 s |
| Longest wait of another request | 1.6 s | about 10 ms |
| One small PDF | 0.9 ms | 1.1 ms |

This holds for `renderLayout`, `storePdf`, the ready-made endpoint, `pdfFromPage` and [lite](./lite.md)'s
`htmlToPdf`. The threads, one fewer than the processor's cores and at most four, start when first needed and are
shared by the whole process. They do not keep it running. They [take memory](#memory).

**To write on the calling thread instead**, for a script or a small container:

```ts
await renderLayout(body, { pool: false });
```

The package does so by itself in browsers, edge runtimes, Bun and Deno, on AWS Lambda (one request at a time, so
nobody waits), inside a worker thread of yours, and when you pass `fontkit`. It also does when threads cannot
start, with one warning in the log.

**To set the threads and their limits**, make a pool and pass it:

```ts
import { createPdfPool } from '@kaisarsofi/html-to-pdf/node-pool';
import { nodePdfHandler } from '@kaisarsofi/html-to-pdf/server';

const pool = createPdfPool({ threads: 8, timeoutMs: 20_000 }); // once, when the server starts

app.post('/api/pdf', nodePdfHandler({ authorize: (req) => !!req.user, pool }));

process.on('SIGTERM', () => pool.close()); // finishes what it has accepted
```

| Option | Default | |
|---|---|---|
| `threads` | cores − 1, from 1 to 4 | PDFs written at once. |
| `maxQueue` | 64 | PDFs waiting for a thread. Past it, code `busy`. |
| `timeoutMs` | 60,000 | Time for one PDF, not counting its wait. Past it, code `timeout`. `Infinity` for no limit. |
| `maxMemoryMb` | Node's own | JavaScript heap of each thread. Past it, code `crashed`. File bytes are not counted. |

The shared threads have no `maxQueue` or `timeoutMs`; the ready-made endpoint has its own `concurrency` and
`maxQueue`.

- **A failure stays with its PDF.** It rejects with a `PdfPoolError`, whose `code` is `busy`, `closed`, `timeout`,
  `crashed`, `unavailable` (no thread could start) or `unsendable`. A stopped thread is replaced, and the other PDFs
  are still written. The endpoint answers `503` for `busy` and `closed`, and `500` for the others. A bad layout is a
  `LayoutError`, as ever.
- **A pool you pass is always used**: it does not fall back to the main thread. `fontkit`, and functions other than
  `images`, are then `unsendable`.
- **An `images` function runs on the main thread**, and its time counts towards `timeoutMs`.
- **If you bundle your server into one file** and deploy it without `node_modules`, the thread's file is lost, and
  PDFs are written on the main thread, with the warning. Keep this package external to avoid that. In Next.js this
  concerns only `output: 'standalone'` built with webpack: set
  `serverExternalPackages: ['@kaisarsofi/html-to-pdf']` in `next.config`.

#### Memory

Threads keep the memory they have used, to use it again. What the process grew to over many PDFs, above its size
before the first one (`renderLayout`, Node 22, macOS; expect other numbers on your server):

| Each PDF | `pool: false` | 1 thread | 2 threads |
|---|---|---|---|
| 200 lines of text | 90 MB | 130 MB | 250 MB |
| The same with 10 MB of images | 200 MB | 1.1 GB | 1.5 GB |

A thread that has written one small PDF takes about 30 MB. The use levels off; it does not grow with every PDF.
`maxMemoryMb` hardly lowers it, as images are not in the heap it limits. What does:

- Smaller images: [`images`](./images.md) options, in the browser that measures.
- Fewer threads: `createPdfPool({ threads: 1 })`.
- `pool: false`, in a separate worker process or container that has nobody waiting on it.

Measure with your own largest document before choosing a container's size.

### The layout is untrusted input

A layout arrives from a client, so treat it like any other request body:

- **It is validated.** `renderLayout` checks it before rendering and throws `LayoutError` for
  anything malformed: an upload cut off on the way, unknown drawing types, non-finite numbers, unbalanced clip scopes, or a
  version this package cannot read. Call `validateLayout()` yourself to reject a request earlier.
- **It cannot make your server fetch anything.** Images must arrive as bytes; an image URL is
  refused. Font URLs are ignored. That closes off server-side request forgery.
- **It cannot choose the server's options.** Only `page` (size, margins, header, footer,
  watermark, break rules), `links`, `outline`, `metadata`, `tagged` and `bundledFallbackFont` are
  read from the layout's `config`; anything else in it, such as `protect` or `fonts`, is dropped.
  `browserConfig(layout.config)` shows what is kept.
- **Images are PNG or JPEG**, checked by their first bytes, and PNGs together may decode to at most
  `limits.maxImagePixels` (100 million): a few KB of PNG can claim to be 20000 × 20000 pixels and
  take seconds to decode. Animated PNGs, damaged ones and ones holding far more data than their size
  needs are left out with a warning, and text and other extra chunks are dropped before decoding.
- **Names are looked up as the layout's own.** A reference to `constructor` or `__proto__` is
  refused like any other missing one.
- **Links are limited** to `http`, `https`, `mailto` and `tel`. A `javascript:` link is refused.
- **Size is capped.** Defaults include 200,000 drawing operations, 50 MB of images, 30 MB of fonts,
  50 MB of unpacked layout and 1,000 pages. [limits.md](./limits.md) lists them all. Raise, lower, or
  switch them off with `limits`; the layout itself cannot:

  ```ts
  await renderLayout(body, { limits: { maxPages: 50, maxImageBytes: 10_000_000 } });
  ```

  Also cap the request body itself: the handler does (`maxBodyBytes`), as do `acceptLayouts` on
  Fastify and `express.raw`'s `limit` on Express. The handler also writes at most `concurrency`
  PDFs at once, so a burst of requests queues instead of exhausting memory.
- **The content is whatever the client says.** The layout is the client's own rendering of the page;
  anyone who can call your endpoint can make it write a PDF that says anything. Put the route behind
  your login (`authorize`).
- **Fields are not tamper-proof.** A [field](#values-only-the-server-decides) replaces the text of the
  element you marked, but an edited client can still draw a box and other text over it. For a document
  others must be able to trust (an invoice, a receipt, a certificate), build it from your own data on
  the server, with [`htmlToPdf()`](./lite.md) or `pdfFromPage()` below.

### What the server can override

`renderLayout(layout, { config })` merges `config` over the options the layout was extracted with.
`page` and `metadata` merge field by field. Use it to fix the page size, the footer or the
author whatever the client asked for. `ignoreLayoutConfig: true` ignores the client's options
entirely.

Server-side fonts can be added as bytes and take precedence:

```ts
import { readFile } from 'node:fs/promises';

await renderLayout(body, {
  fonts: [{ family: 'Brand Sans', weight: 400, bytes: await readFile('fonts/BrandSans-Regular.ttf') }],
});
```

## Your server starts it: a headless page measures

With no user browser to measure in, bring a headless one. `pdfFromPage` loads your HTML into a
Playwright or Puppeteer page, injects a 32 KB (gzipped) measuring script, and writes the PDF in Node with
the same code as above. You can't measure a document without a layout engine; this keeps the
browser's job to the minimum.

```ts
import { chromium } from 'playwright';
import { pdfFromPage } from '@kaisarsofi/html-to-pdf/headless';

const browser = await chromium.launch(); // once; reuse it for every PDF

export async function invoicePdf(html: string) {
  const page = await browser.newPage();
  try {
    const { bytes } = await pdfFromPage(page, {
      html,
      selector: '#invoice',
      config: { page: { footer: 'Page {page} of {pages}' } },
    });
    return bytes;
  } finally {
    await page.close();
  }
}
```

Puppeteer pages work the same way: `pdfFromPage(await browser.newPage(), { url })`. Neither
library is a dependency of this package; install the one you use.

Keeping costs down:

- **Launch the browser once** and open a page per PDF. Launching Chromium takes seconds, while
  a new page takes milliseconds.
- **Use the headless shell** (`chromium.launch()` in Playwright uses it by default). It is
  smaller and starts faster than full Chrome.
- **Measure only.** The browser's work ends when the layout is read; the PDF is written in Node.
- **Sandbox untrusted HTML.** If the HTML comes from users, the page can request anything the
  server can reach. Block requests you do not expect, for example with Playwright's
  `page.route()`.

## Only storing the file

If your server only needs to keep the PDF, make it in the browser and upload the bytes straight
to your bucket with a pre-signed URL. Your server only signs the URL:

```ts
const { bytes } = await generatePdf('#invoice');
const { uploadUrl, fileUrl } = await (await fetch('/api/pdf-upload-url')).json();
await fetch(uploadUrl, { method: 'PUT', body: bytes, headers: { 'content-type': 'application/pdf' } });
```

## The layout format

`extractLayout` returns a plain object with `format: "html-to-pdf/layout"` and a `version`. A
layout is rendered by the same version of the package that made it; a server on a different
version refuses it with a clear message rather than drawing it wrongly. Keep the browser and
server on the same release.
