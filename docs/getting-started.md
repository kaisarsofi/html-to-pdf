# Getting started

[Docs](./README.md) › Getting started

Four short steps. Each one works on its own, so stop when you have what you need.

1. [Download a PDF](#1-download-a-pdf)
2. [Make it look like a document](#2-make-it-look-like-a-document)
3. [Make it on your server](#3-make-it-on-your-server)
4. [Protect the values that matter](#4-protect-the-values-that-matter)

## Before you start

```sh
npm install @kaisarsofi/html-to-pdf
```

You need a page with something on it to save. This one will do:

```html
<div id="invoice">
  <h1>Invoice 42</h1>
  <table style="width: 100%">
    <thead><tr><th align="left">Item</th><th align="right">Price</th></tr></thead>
    <tbody>
      <tr><td>Design</td><td align="right">₹12,000</td></tr>
      <tr><td>Hosting</td><td align="right">₹400</td></tr>
    </tbody>
  </table>
  <p>Total: <b>₹12,400</b></p>
  <button id="save" data-pdf-hide>Download PDF</button>
</div>
```

`data-pdf-hide` keeps the button out of the PDF.

## 1. Download a PDF

```ts
import { downloadPdf } from '@kaisarsofi/html-to-pdf';

document.querySelector<HTMLButtonElement>('#save')!.onclick = () => downloadPdf('#invoice', 'invoice.pdf');
```

Click the button. A PDF lands in your downloads. Try selecting its text: it is real text.

**Good to know**

- The first argument is a CSS selector or an element.
- Call it from a click. The element has to be on the page.
- In React, use [`usePdf`](./frameworks.md#react): it gives you the ref and a `busy` state.

## 2. Make it look like a document

Options go in the third argument. All of them are optional.

```ts
await downloadPdf('#invoice', 'invoice.pdf', {
  page: {
    margin: 48, // points: 72 to an inch, 2.83 to a millimetre
    header: { left: 'Northwind Ltd', right: '{date}' },
    footer: 'Page {page} of {pages}',
  },
  metadata: { title: 'Invoice 42', author: 'Northwind Ltd' },
});
```

Long tables repeat their header on every page, and no row is cut in two. To start something on a new page,
use CSS:

```css
.terms { break-before: page; }
```

If something looks different from your screen, the result says why:

```ts
import { generatePdf } from '@kaisarsofi/html-to-pdf';

const { bytes, pageCount, warnings, notes } = await generatePdf('#invoice');
console.log(warnings); // for example: an image the browser would not let the page read
```

`generatePdf` returns the file's bytes instead of saving it.

## 3. Make it on your server

Do this when you want to store the PDF, email it or keep a record. Your server does not need Chrome: the
browser measures the page, and your server writes the file.

**In the browser**, change one line:

```ts
import { openPdf } from '@kaisarsofi/html-to-pdf';

document.querySelector<HTMLButtonElement>('#save')!.onclick = () => openPdf('#invoice', '/api/pdf');
```

**On the server**, add one route:

```ts
// Next.js: app/api/pdf/route.ts
import { createPdfHandler } from '@kaisarsofi/html-to-pdf/server';

export const POST = createPdfHandler();
```

```ts
// or Express
import express from 'express';
import { nodePdfHandler } from '@kaisarsofi/html-to-pdf/server';

const app = express();
app.post('/api/pdf', nodePdfHandler());
app.listen(3000);
```

Click again. The same PDF opens in a new tab, this time written by your server.

To store it and answer with a link, add `save`. This version keeps the files in a folder:

```ts
import { mkdir, writeFile } from 'node:fs/promises';
import { nodePdfHandler } from '@kaisarsofi/html-to-pdf/server';

await mkdir('pdfs', { recursive: true });
app.use('/pdfs', express.static('pdfs'));

app.post('/api/pdf', nodePdfHandler({
  save: async (pdf, { key }) => {
    await writeFile(`pdfs/${key}.pdf`, pdf.bytes);
    return { url: `/pdfs/${key}.pdf` };
  },
}));
```

`openPdf` opens that link. For S3 and others, see [the recipe](./recipes.md#an-invoice-with-a-permanent-link).

## 4. Protect the values that matter

The page comes from the user's browser, and anyone can edit a page before clicking. So let the server write
the values you rely on. Mark them in the page:

```html
<p>Total: <b data-pdf-field="total">₹12,400</b></p>
```

And give the server's value for each request:

```ts
import type { Request } from 'express';
import { nodePdfHandler } from '@kaisarsofi/html-to-pdf/server';

type InvoiceRequest = Request & { user?: { id: string } }; // `user` is what your login adds

app.post('/api/invoices/:id/pdf', nodePdfHandler<InvoiceRequest>({
  authorize: (req) => !!req.user, // your own login check
  options: async (req) => {
    const invoice = await loadInvoice(req.params.id); // your own code
    return { fields: { total: invoice.total } };
  },
}));
```

Edit the total in the browser's tools and click: the PDF still shows the server's number.

## No page to copy?

If your server makes the document from its own data, and nobody has it open, skip the browser altogether:

```ts
import { writeFile } from 'node:fs/promises';
import { htmlToPdf } from '@kaisarsofi/html-to-pdf/lite';

const { bytes } = await htmlToPdf('<h1>Invoice {{number}}</h1><p>Thank you, {{name}}.</p>', {
  data: { number: 42, name: 'Asha Khan' },
});
await writeFile('invoice.pdf', bytes);
```

[Lite](./lite.md) lists the CSS it knows and has four templates to start from.

## Where next

- [Recipes](./recipes.md): email, WhatsApp, passwords, receipts, nightly reports
- [Configuration](./configuration.md): every option
- [Troubleshooting](./troubleshooting.md): when something looks wrong
