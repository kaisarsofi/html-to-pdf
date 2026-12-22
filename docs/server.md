# PDFs on a server

The library makes a PDF in two halves:

1. **Measure**: read where the browser put every word, box and image. This needs a real layout
   engine, so it runs in a browser.
2. **Write**: choose the page breaks and draw the pages with `pdf-lib`. This is plain
   JavaScript with no DOM and no network, so it runs anywhere.

`generatePdf` does both in the browser. The two halves are also available separately, so the
PDF can be written on your server. Pick by who starts the PDF:

| Who starts it | Use | Browser on the server? | Output |
|---|---|---|---|
| A user, by clicking | `extractLayout()` in their browser, then `renderLayout()` on your server | No | Exactly what `generatePdf` makes |
| Your server (cron, webhook, email) | `pdfFromPage()` with a Playwright or Puppeteer page | Yes, for measuring only | Exactly what `generatePdf` makes |
| A user, and you only need to store the file | `generatePdf()` in their browser, then upload the bytes to a pre-signed URL | No | The same; your server never touches it |

All three produce the same PDF because the writing code is the same in each.

## A user clicks: the browser measures, the server writes

The user's browser has already laid the page out, so it measures and sends the layout as JSON.
Your server writes the PDF with no browser, which makes this the cheapest way to make PDFs on a
server: a Node function and no Chromium. Writing the nine example documents (one to three pages each)
took 4–182 ms each in Node 22 on an Apple-silicon laptop. Their layouts were 25–182 KB of JSON,
4–38 KB gzipped, plus the bytes of any web font the page uses (Inter is ~160 KB, which the server
can supply instead: see `fonts` below).

`packLayout(layout)` gzips it in the browser (a 5000-row table: 4.4 MB of JSON, 308 KB packed),
and `renderLayout` takes the request body's bytes as they are, packed or not:

```ts
const body = await packLayout(await extractLayout('#report'));
await fetch('/api/pdf', { method: 'POST', body });
// server: renderLayout(new Uint8Array(await request.arrayBuffer()))
```

Unpacking stops at `limits.maxLayoutBytes` (150 MB), so a small upload cannot expand without limit.
On Node the PDF is compressed with Node's own zlib, which is several times faster.

```ts
// In the browser
import { extractLayout } from '@kaisarsofi/html-to-pdf';

const layout = await extractLayout('#invoice', {
  page: { footer: 'Page {page} of {pages}' },
});
const res = await fetch('/api/invoices/1042/pdf', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(layout),
});
const { url } = await res.json(); // the link to the stored PDF
```

```ts
// On the server: Next.js route handler (app/api/invoices/[id]/pdf/route.ts)
import { renderLayout, LayoutError } from '@kaisarsofi/html-to-pdf/server';

export async function POST(request: Request) {
  try {
    const { bytes } = await renderLayout(await request.text(), {
      // Anything the client must not decide, set here. It overrides the layout's own options.
      config: { metadata: { author: 'Northwind Ltd' } },
    });
    const url = await uploadToBucket(bytes); // S3, R2, GCS: your own code
    return Response.json({ url });
  } catch (err) {
    if (err instanceof LayoutError) return new Response(err.message, { status: 400 });
    throw err;
  }
}
```

```ts
// Express
import express from 'express';
import { renderLayout } from '@kaisarsofi/html-to-pdf/server';

app.post('/pdf', express.text({ type: 'application/json', limit: '25mb' }), async (req, res) => {
  const { bytes } = await renderLayout(req.body);
  res.type('application/pdf').send(Buffer.from(bytes));
});
```

The layout carries everything the PDF needs. Images are fetched and sized in the browser, which
can read them, and their bytes go inside the layout. The fonts the document actually uses go
the same way. The server requests nothing.

`/server` imports nothing from Node and never touches the DOM, so the same code runs in Node 18+,
Bun, Deno, AWS Lambda, Vercel and Netlify functions, and edge runtimes such as Cloudflare
Workers.

### The layout is untrusted input

A layout arrives from a client, so treat it like any other request body:

- **It is validated.** `renderLayout` checks it before rendering and throws `LayoutError` for
  anything malformed: unknown drawing types, non-finite numbers, unbalanced clip scopes, or a
  version this package cannot read. Call `validateLayout()` yourself to reject a request earlier.
- **It cannot make your server fetch anything.** Images must arrive as bytes; an image URL is
  refused. Font URLs are ignored. That closes off server-side request forgery.
- **Links are limited** to `http`, `https`, `mailto` and `tel`. A `javascript:` link is refused.
- **Size is capped.** Defaults are 200,000 drawing operations, 50 MB of images, 30 MB of fonts and
  1,000 pages. Change them with `limits`:

  ```ts
  await renderLayout(body, { limits: { maxPages: 50, maxImageBytes: 10_000_000 } });
  ```

  Also cap the request body itself in your framework, as in the Express example.
- **The content is whatever the client says.** The layout is the client's own rendering of the
  page. Anyone who can call your endpoint can make it write a PDF that says anything. If the
  document must be authoritative, such as an invoice you will rely on later, render it from your
  own data on the server with `pdfFromPage()` below, and keep `renderLayout` for documents the
  user is creating for themselves.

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
Playwright or Puppeteer page, injects a 19 KB (gzipped) measuring script, and writes the PDF in Node with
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
