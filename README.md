<div align="center">

<h1>@kaisarsofi/html-to-pdf</h1>

**Turn any element on your page into a real PDF: in the browser, or on your server without Chrome.**

[![npm](https://img.shields.io/npm/v/@kaisarsofi/html-to-pdf?color=4f46e5)](https://www.npmjs.com/package/@kaisarsofi/html-to-pdf)
[![downloads](https://img.shields.io/npm/dm/@kaisarsofi/html-to-pdf?color=4f46e5)](https://www.npmjs.com/package/@kaisarsofi/html-to-pdf)
[![CI](https://github.com/kaisarsofi/html-to-pdf/actions/workflows/ci.yml/badge.svg)](https://github.com/kaisarsofi/html-to-pdf/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@kaisarsofi/html-to-pdf?color=4f46e5)](./LICENSE)

[Getting started](./docs/getting-started.md) · [Recipes](./docs/recipes.md) · [All docs](./docs/README.md) · [Comparison](./docs/comparison.md)

<img src="https://raw.githubusercontent.com/kaisarsofi/html-to-pdf/main/docs/media/hero.webp" width="800" alt="Step by step: one line of code, a click on Download PDF, then a saved two-page A4 PDF with selectable text." />

</div>

## Quick start

```sh
npm install @kaisarsofi/html-to-pdf
```

```ts
import { downloadPdf } from '@kaisarsofi/html-to-pdf';

button.onclick = () => downloadPdf('#invoice', 'invoice.pdf');
```

That is a complete setup. The PDF has your fonts, colours, images and links, its text can be selected and
searched, and no page ends halfway through a table row.

## Contents

- [Why this package](#why-this-package)
- [How it compares](#how-it-compares)
- [Pick your setup](#pick-your-setup)
- [Examples](#examples)
- [What works, and what does not](#what-works-and-what-does-not)
- [Security](#security)
- [Questions](#questions)
- [Documentation](#documentation)

## Why this package

- **Real text, not a screenshot.** Sharp at any zoom, searchable, and small: the nine example documents
  come to 215 KB together.
- **Your server can write the PDF without Chrome.** The user's browser has already laid the page out. It
  sends the measurements, and a plain Node function writes the file.
- **Your server stays responsive.** On Node, PDFs are written on worker threads by default, so a long one
  does not hold up other requests. Nothing to set up.
- **Prices nobody can edit.** Your server fills in the values that matter, whatever the browser sent.
- **Pages that break well.** Lines, rows, images and small cards stay whole, table headers repeat, and a
  heading stays with its text.
- **No browser needed for your own templates.** `/lite` turns invoice-style HTML into a PDF in about 10 ms.

## How it compares

| | This package | html2pdf.js | dompdf.js | SnapDOM PDF | react-pdf, pdfmake | Puppeteer, Playwright |
|---|---|---|---|---|---|---|
| You give it | Your page or HTML | Your page | Your page | Your page | Their own format | Any page |
| Text in the PDF | Text | A picture | Text | Part text, part picture | Text | Text |
| Made in the user's browser | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ |
| Made on a server without Chrome | ✅ | ❌ | ❌ | ❌ | ✅ | ❌ |
| Server fills in values on the user's page | ✅ | ❌ | ❌ | ❌ | – | – |
| Fillable forms | ❌ | ❌ | ✅ | ✅ | react-pdf | ❌ |
| PDF/A | ❌ | ❌ | ✅ | ❌ | ✅ | ❌ |

Measured on the same nine documents:

| | This package | html2pdf.js | dompdf.js | SnapDOM PDF | Chrome `page.pdf()` |
|---|---|---|---|---|---|
| Words you can select | 100% | 0% | 98% | 100% | 99% |
| Text drawn as letters | 100% | 0% | 100% | 24% | 100% |
| All nine PDFs | 215 KB | 8.4 MB | 1.3 MB | 5.4 MB | 708 KB |
| Average time | 96 ms | 157 ms | 25 ms | 378 ms | 24 ms, plus running Chrome |

**Choose something else** for fillable forms (dompdf.js, SnapDOM PDF), for PDF/A (pdfmake, react-pdf), for
documents of thousands of pages in the browser (dompdf.js), or if you already run Chrome and need any
website (Puppeteer). The full tables, versions and method are in the [comparison](./docs/comparison.md).

## Pick your setup

| You want | In the browser | On the server |
|---|---|---|
| **1.** A download button | `downloadPdf('#invoice', 'invoice.pdf')` | nothing |
| **2.** The PDF made on your server, to store or email | `openPdf('#invoice', '/api/pdf')` | `createPdfHandler()` |
| **3.** A PDF from your own HTML, with no browser open | nothing | `htmlToPdf(html, { data })` |

Not sure? Start with 1. Moving to 2 later changes one line in the browser.

## Examples

### Download button

```ts
import { downloadPdf } from '@kaisarsofi/html-to-pdf';

await downloadPdf('#report', 'report.pdf', {
  page: { size: 'A4', margin: 40, footer: 'Page {page} of {pages}' }, // margins in points, 72 to an inch
});
```

Add `data-pdf-hide` to anything that should stay out of the PDF, such as the button itself.

### React

```tsx
import { usePdf } from '@kaisarsofi/html-to-pdf/react-lazy'; // loads the library on the first click

export function Invoice() {
  const pdf = usePdf<HTMLDivElement>();
  return (
    <>
      <button onClick={() => pdf.download('invoice.pdf')} disabled={pdf.busy}>
        {pdf.busy ? 'Preparing…' : 'Download PDF'}
      </button>
      <div ref={pdf.ref}>…</div>
    </>
  );
}
```

Works in Next.js as it is. [Next.js, Vue and plain HTML](./docs/frameworks.md)

### PDF made on your server

<div align="center">
<img src="https://raw.githubusercontent.com/kaisarsofi/html-to-pdf/main/docs/media/server.webp" width="800" alt="Step by step: openPdf in the browser, createPdfHandler on the server, then a PDF written by the server." />
</div>

```ts
// Browser: measures the page, sends it, opens the PDF in a new tab
import { openPdf } from '@kaisarsofi/html-to-pdf';

button.onclick = () => openPdf('#invoice', '/api/pdf');
```

```ts
// Server: Next.js (app/api/pdf/route.ts), Hono, Bun, Deno, Cloudflare Workers
import { createPdfHandler } from '@kaisarsofi/html-to-pdf/server';

export const POST = createPdfHandler();
```

```ts
// Server: Express, or Node's own http
import { nodePdfHandler } from '@kaisarsofi/html-to-pdf/server';

app.post('/api/pdf', nodePdfHandler());
```

Fastify and NestJS need [one more line](./docs/recipes.md#nestjs-and-fastify).

On Node, the PDF is written on a worker thread, and on the main thread where threads cannot start.
[Turn that off, set the number of threads, or see how much memory they use](./docs/server.md#worker-threads)

### Store it and answer with a link

```ts
export const POST = createPdfHandler({
  authorize: (req) => isSignedIn(req), // otherwise 401
  find: async (key) => bucket.linkIfExists(`${key}.pdf`), // made before? send that one
  save: async (pdf, { key }) => ({ url: await bucket.put(`${key}.pdf`, pdf.bytes) }),
});
```

`isSignedIn` and `bucket` are your own code: S3, R2, Firebase or a folder.
[A complete version with S3](./docs/recipes.md#an-invoice-with-a-permanent-link)

### Values only the server decides

A user can edit your page before clicking. Mark what must be right, and the server writes it:

```html
<td data-pdf-field="total">₹12,400.00</td>
```

```ts
createPdfHandler({
  options: async (req) => {
    const invoice = await loadInvoice(req);
    return { fields: { total: invoice.total } };
  },
});
```

Whatever the browser sent for `total` is thrown away. If the element is missing, the request is refused.

### A PDF from your own HTML, with no browser

<div align="center">
<img src="https://raw.githubusercontent.com/kaisarsofi/html-to-pdf/main/docs/media/lite.webp" width="800" alt="Step by step: htmlToPdf with your own HTML and data, run on the server, then a PDF made without a browser." />
</div>

```ts
import { htmlToPdf } from '@kaisarsofi/html-to-pdf/lite';

const { bytes } = await htmlToPdf(
  `<h1>Invoice {{number}}</h1>
   <table style="width:100%">
     {{#each items}}<tr><td>{{name}}</td><td align="right">{{price}}</td></tr>{{/each}}
   </table>`,
  { data: { number: 42, items: [{ name: 'Design', price: '₹12,400' }] } },
);
```

It knows everyday CSS: tables, flexbox, grid, gradients, shadows, SVG.
[What it supports, and four ready templates](./docs/lite.md)

### Headers, footers, page numbers, watermark

```ts
await downloadPdf('#report', 'report.pdf', {
  page: {
    header: { left: '{title}', right: '{date}' },
    footer: 'Page {page} of {pages}',
    watermark: 'DRAFT',
  },
});
```

### One long page instead of A4

```ts
await downloadPdf('#receipt', 'receipt.pdf', { page: { mode: 'continuous' } });
```

<div align="center">
<img src="https://raw.githubusercontent.com/kaisarsofi/html-to-pdf/main/docs/media/modes.webp" width="800" alt="The same invoice as two A4 pages and as one continuous page, side by side." />
</div>

### Choose where a page breaks

```css
.chapter { break-before: page; }  /* start on a new page */
.summary { break-inside: avoid; } /* keep in one piece */
```

`previewPageBreaks('#report')` draws the breaks on your page while you work on it.

### Raise or lower the limits

```ts
createPdfHandler({ maxBodyBytes: 2_000_000, limits: { maxPages: 10 } }); // public: small documents only
createPdfHandler({ maxBodyBytes: 200_000_000, limits: { maxPages: 20_000, maxPrims: Infinity } }); // internal: huge ones
```

An error names the limit it met. [Every limit and its default](./docs/limits.md)

**More:** [email a PDF](./docs/recipes.md#email-a-quote-with-the-pdf-attached) ·
[share on WhatsApp](./docs/recipes.md#send-it-on-whatsapp-or-share-it) ·
[password](./docs/recipes.md#a-draft-watermark-or-a-password) ·
[tickets and receipts](./docs/recipes.md#a-receipt-or-a-ticket) ·
[nightly reports](./docs/recipes.md#a-nightly-report-with-no-user)

## What works, and what does not

| ✅ Works | |
|---|---|
| **Text** | Your web fonts, WOFF2 and variable ones too. Any language, and emoji |
| **Design** | Backgrounds, gradients, borders, rounded corners, shadows, transforms, `clip-path` |
| **Content** | Images, SVG, canvas and WebGL charts, filled-in forms, lists, links, same-site iframes |
| **PDF** | Bookmarks, page numbers, watermarks, passwords, tags for screen readers, title and author |

| ⚠️ Know before you start | |
|---|---|
| **Images from another site** | They need CORS headers, or a [loader](./docs/images.md). Otherwise they are left out, with a warning |
| **Embeds from another site** | A YouTube or map `<iframe>` stays blank: no script can read it |
| **Not drawn** | Inset shadows, `backdrop-filter`, `clip-path: url()` |
| **Close, not exact** | Radial and conic gradients |
| **Size** | About 240 KB gzipped before the first PDF. `/react-lazy` adds 2 KB until someone clicks |

Nothing changes silently: `warnings` lists what is missing from the PDF, and `notes` what was approximated.

## Security

What a browser sends to your server is not trusted:

- It is checked before use. Broken, cut-off or oversized uploads get a `4xx`, and your error details are never sent.
- It cannot make your server open a URL or a file.
- It cannot choose passwords, fonts or limits. Those are the server's.

**Your part:** put the route behind your login with `authorize`. [`fields`](#values-only-the-server-decides)
replace the values you name, but are not tamper-proof: build documents others must trust from your own data.
To report a problem, see [SECURITY.md](./SECURITY.md).
[The details](./docs/server.md#the-layout-is-untrusted-input)

## Questions

<details>
<summary><b>Does my server need Chrome, Puppeteer or Playwright?</b></summary>

No, not for setups 1 to 3. You need one only when the server has to copy a full page, with nobody's browser
open, that uses CSS `/lite` does not know. `pdfFromPage()` does that, and uses the browser only to measure.
</details>

<details>
<summary><b>Will making PDFs slow down my Node server?</b></summary>

Other requests keep being answered: PDFs are written on worker threads, up to four at once. The threads use
memory of their own, so on a small container [set fewer, or turn them off](./docs/server.md#memory).
</details>

<details>
<summary><b>Why does the PDF not look like my phone's screen?</b></summary>

By default everyone gets the desktop layout in the light theme, so the document is the same on every device.
`render: false` copies the element exactly as it is on screen.
</details>

<details>
<summary><b>The text is too small.</b></summary>

A wide desktop layout is being fitted to A4. Lay it out narrower: `render: { contentWidth: 700 }`.
</details>

<details>
<summary><b>Some images are missing.</b></summary>

They come from a site that does not let scripts read them. [Two ways to fix it](./docs/images.md)
</details>

<details>
<summary><b>I use html2pdf.js or Puppeteer today. How do I switch?</b></summary>

The [migration guide](./docs/migrating.md) maps every option.
</details>

Something else? See [troubleshooting](./docs/troubleshooting.md).

## Documentation

| Start | Do | Look up | Understand |
|---|---|---|---|
| [Getting started](./docs/getting-started.md) | [Recipes](./docs/recipes.md) | [Configuration](./docs/configuration.md) | [How it works](./docs/how-it-works.md) |
| [Frameworks](./docs/frameworks.md) | [Server](./docs/server.md) | [Limits](./docs/limits.md) | [Comparison](./docs/comparison.md) |
| [Lite](./docs/lite.md) | [Migrating](./docs/migrating.md) | [Fonts](./docs/fonts.md) · [Images](./docs/images.md) | [Changelog](./CHANGELOG.md) · [Roadmap](./ROADMAP.md) |

## Contributing

Found a page that comes out wrong? [Open an issue](https://github.com/kaisarsofi/html-to-pdf/issues) with a
small piece of HTML that shows it.

```sh
npm install
npm run build && python3 scripts/serve.py   # examples at http://localhost:4173/examples/
npm run test:all                            # needs: npx playwright install chromium
```

## License

[MIT](./LICENSE) © Kaisar Sofi. Licences of the bundled fonts are in [`NOTICE`](./NOTICE).
