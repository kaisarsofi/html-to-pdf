# Recipes

[Docs](./README.md) › Recipes

Complete setups for common jobs. Each one is all the code you need.

| I want to… | Recipe |
|---|---|
| Put a download button on a page | [Download button](#a-download-button) |
| Have my server make the PDF and give me a link | [Invoice with a permanent link](#an-invoice-with-a-permanent-link) |
| Get a PDF from my server without storing it | [No storage](#a-pdf-from-the-server-without-storing-it) |
| Email a quote with the PDF attached | [Email](#email-a-quote-with-the-pdf-attached) |
| Send a PDF on WhatsApp or from a phone's share menu | [Share](#send-it-on-whatsapp-or-share-it) |
| Print a long report with page numbers | [Report](#a-long-report-with-page-numbers) |
| Mark drafts, or lock a statement with a password | [Draft and password](#a-draft-watermark-or-a-password) |
| Print a receipt or a ticket | [Receipt](#a-receipt-or-a-ticket) |
| Make PDFs at night, with no user there | [Nightly report](#a-nightly-report-with-no-user) |
| Use NestJS or Fastify | [NestJS and Fastify](#nestjs-and-fastify) |

## A download button

No server. The PDF is made in the user's browser.

```tsx
'use client';
import { usePdf } from '@kaisarsofi/html-to-pdf/react-lazy';

export function Invoice({ invoice }) {
  const pdf = usePdf<HTMLDivElement>();
  return (
    <>
      <button onClick={() => pdf.download(`${invoice.number}.pdf`)} disabled={pdf.busy}>
        {pdf.busy ? 'Preparing…' : 'Download PDF'}
      </button>
      {pdf.error && <p role="alert">The PDF could not be made. Please try again.</p>}
      <div ref={pdf.ref}>{/* the invoice */}</div>
    </>
  );
}
```

## An invoice with a permanent link

The user clicks, your server writes the PDF and stores it, and it opens in a new tab. Clicking again
on an unchanged invoice returns the stored file without writing it again.

```tsx
// The button
const pdf = usePdf<HTMLDivElement>();

<button onClick={() => pdf.open(`/api/invoices/${invoice.id}/pdf`)} disabled={pdf.busy}>
  Open PDF
</button>
<div ref={pdf.ref}>{/* the invoice */}</div>
```

```ts
// app/api/invoices/[id]/pdf/route.ts (Next.js, with an S3 bucket)
import { HeadObjectCommand, NotFound, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { LayoutError, storePdf } from '@kaisarsofi/html-to-pdf/server';

const s3 = new S3Client();
const Bucket = process.env.PDF_BUCKET;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const invoice = await getInvoiceForUser((await params).id); // your own access check, always first
  const pathOf = (key: string) => `invoices/${invoice.id}/${key}.pdf`;
  const linkTo = (key: string) => `https://files.example.com/${pathOf(key)}`;

  try {
    const { stored } = await storePdf(await request.arrayBuffer(), {
      title: invoice.number,
      find: (key) =>
        s3.send(new HeadObjectCommand({ Bucket, Key: pathOf(key) })).then(
          () => linkTo(key),
          (error) => {
            if (error instanceof NotFound) return null;
            throw error;
          },
        ),
      save: async (key, { bytes }) => {
        await s3.send(new PutObjectCommand({ Bucket, Key: pathOf(key), Body: bytes, ContentType: 'application/pdf' }));
        return linkTo(key);
      },
    });
    return Response.json({ url: stored });
  } catch (error) {
    if (error instanceof LayoutError) return new Response('Invalid page', { status: 400 });
    throw error;
  }
}
```

For another store (Firebase, R2, a database) change only `find` and `save`.

The page comes from the user's browser, so it says what that user's browser showed. That suits
a document people make for their customers. When the content must be proven, such as a signed statement,
make it from your own data: see [the nightly report](#a-nightly-report-with-no-user).

## A PDF from the server without storing it

Answer with the PDF itself. `pdf.open` and `requestPdf` understand that too.

```ts
// Express
import express from 'express';
import { LAYOUT_CONTENT_TYPE, renderLayout } from '@kaisarsofi/html-to-pdf/server';

app.post('/api/pdf', express.raw({ type: LAYOUT_CONTENT_TYPE, limit: '30mb' }), async (req, res) => {
  const { bytes } = await renderLayout(req.body, { limits: { maxPages: 50 } });
  res.type('application/pdf').send(Buffer.from(bytes));
});
```

Two limits apply: Express's on the body, and the library's `limits` on what is in it. [limits.md](./limits.md) has
settings for a small public endpoint and for very long reports.

```ts
await openPdf('#quote', '/api/pdf');
```

## Email a quote with the PDF attached

The browser measures the quote, and your server writes the PDF and sends it.

```tsx
const pdf = usePdf<HTMLDivElement>();

async function send() {
  const sent = await pdf.request(`/api/quotes/${quote.id}/email`);
  if (sent) toast.success(`Sent to ${quote.customerEmail}`);
}
```

```ts
// app/api/quotes/[id]/email/route.ts (any mail library: Resend, nodemailer, SES)
import { pdfFileName, renderLayout } from '@kaisarsofi/html-to-pdf/server';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const quote = await getQuoteForUser((await params).id);
  const { bytes } = await renderLayout(await request.arrayBuffer(), {
    config: { metadata: { title: quote.number } },
  });

  await mail.send({
    to: quote.customerEmail, // from your data, not from the request
    subject: `Your quote ${quote.number}`,
    text: 'Your quote is attached.',
    attachments: [{ filename: pdfFileName(quote.number), content: Buffer.from(bytes) }],
  });
  return Response.json({ sent: true });
}
```

## Send it on WhatsApp, or share it

**With a link.** A WhatsApp link can carry text but not a file, so send the link from
[the invoice recipe](#an-invoice-with-a-permanent-link). Get it before the click that opens WhatsApp:
browsers block a tab opened after a wait.

```tsx
const [url, setUrl] = useState<string>();
const prepare = async () => setUrl((await pdf.request(`/api/quotes/${quote.id}/pdf`))?.url);

const text = encodeURIComponent(`Hello ${customer.name}, here is your quote: ${url}`);

{url
  ? <a href={`https://wa.me/${customer.phoneDigits}?text=${text}`} target="_blank" rel="noopener">Send on WhatsApp</a>
  : <button onClick={prepare} disabled={pdf.busy}>Prepare</button>}
```

`phoneDigits` is the full international number with digits only: `919876543210`.

**With the file, on a phone.** The share menu takes the PDF itself, to WhatsApp, Mail or anything else.
It must open straight from a tap, so make the file first and share it on a second tap:

```tsx
const [file, setFile] = useState<File>();

async function prepare() {
  const made = await pdf.generate();
  if (made) setFile(new File([made.bytes as BlobPart], 'quote.pdf', { type: 'application/pdf' }));
}

{file && navigator.canShare?.({ files: [file] })
  ? <button onClick={() => navigator.share({ files: [file] })}>Share</button>
  : <button onClick={prepare} disabled={pdf.busy}>Prepare PDF</button>}
```

## A long report with page numbers

```ts
await downloadPdf('#report', 'annual-report.pdf', {
  page: {
    margin: { top: 48, bottom: 48, left: 40 },
    header: { left: '{title}', right: '{date}' },
    footer: 'Page {page} of {pages}',
  },
  metadata: { title: 'Annual report 2026', author: 'Northwind Ltd' },
});
```

Table headings repeat on each page and no row is cut. To start a chapter on a new page:

```css
.chapter { break-before: page; }
```

`previewPageBreaks('#report')` shows on the page where each break will fall.

## A draft watermark, or a password

```ts
await downloadPdf('#contract', 'contract-draft.pdf', { page: { watermark: 'DRAFT' } });
```

Set a password on the server, so that it never reaches the browser:

```ts
const { bytes } = await renderLayout(await request.arrayBuffer(), {
  config: {
    protect: { userPassword: customer.statementPassword, permissions: { copy: false } },
  },
});
```

## A receipt or a ticket

A page of your own size, in points (72 to an inch):

```ts
await downloadPdf('#ticket', 'ticket.pdf', {
  page: { size: { width: 298, height: 420 }, margin: 12 }, // A6
  render: { contentWidth: 360 },
});
```

For a till receipt, one page as long as its content:

```ts
await downloadPdf('#receipt', 'receipt.pdf', {
  page: { mode: 'continuous' },
  render: { contentWidth: 300 },
});
```

## A nightly report, with no user

No user's browser is open, so a headless one measures the page.

```ts
import { chromium } from 'playwright';
import { pdfFromPage } from '@kaisarsofi/html-to-pdf/headless';

const browser = await chromium.launch(); // once; reuse it for every PDF

export async function salesReport(html: string) {
  const page = await browser.newPage();
  try {
    const { bytes } = await pdfFromPage(page, { html, selector: '#report' });
    return bytes;
  } finally {
    await page.close();
  }
}
```

## NestJS and Fastify

Fastify turns away bodies over 1 MB and content types it does not know. One line in `main.ts` lets measured pages in, with
a larger limit for them only:

```ts
import { acceptLayouts } from '@kaisarsofi/html-to-pdf/server';

const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
acceptLayouts(app.getHttpAdapter().getInstance()); // plain Fastify: acceptLayouts(fastify)
```

```ts
@Post(':id/pdf')
async createPdf(@Param('id') id: string, @Body() layout: Buffer, @Req() request: AuthedRequest) {
  const invoice = await this.invoices.getForUser(id, request.user);
  try {
    const { stored } = await storePdf(layout, {
      title: invoice.number,
      find: (key) => this.files.linkTo(`invoices/${id}/${key}.pdf`),
      save: (key, { bytes }) => this.files.put(`invoices/${id}/${key}.pdf`, bytes),
    });
    return { url: stored };
  } catch (error) {
    if (error instanceof LayoutError) throw new BadRequestException('Invalid page');
    throw error;
  }
}
```

## Sending the page with your own HTTP client

When a request needs a token, or goes through axios or your own helper, pass a function instead of a URL.
It gets a `File` that already has the right content type:

```ts
const { url } = await requestPdf('#invoice', (layout) =>
  api.post(`/invoices/${id}/pdf`, layout, { headers: { Authorization: `Bearer ${token}` } }),
);
```

The same works in `openPdf`, `pdf.request` and `pdf.open`. To keep the file and send it later, use
`layoutFile('#invoice')`.
