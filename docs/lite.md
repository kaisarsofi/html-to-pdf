# Lite: HTML to PDF with no browser at all

[Docs](./README.md) › Lite

`@kaisarsofi/html-to-pdf/lite` turns HTML and everyday CSS into a PDF on a server. No headless Chrome,
no user's browser, no native module, no network. It is for documents you write yourself: invoices,
quotes, statements, receipts, itineraries, letters. Tables, flexbox, grid, gradients, shadows and SVG
charts and icons included.

```ts
import { htmlToPdf } from '@kaisarsofi/html-to-pdf/lite';

const { bytes, pageCount, warnings } = await htmlToPdf(
  `<h1>Invoice {{number}}</h1>
   <p>For {{customer}}</p>
   <table style="width:100%">
     {{#each items}}<tr><td>{{name}}</td><td align="right">{{price}}</td></tr>{{/each}}
   </table>`,
  {
    data: { number: 42, customer: 'Asha Khan', items: [{ name: 'Design', price: '₹12,400' }] },
    page: { size: 'A4', margin: 40, footer: 'Page {page} of {pages}' },
  },
);
```

`bytes` is a `Uint8Array`: write it to a file, upload it, attach it to an email, or answer with it.
Works in Node 18+, Bun, Deno, serverless functions and edge runtimes.

**Lite or full?** Lite knows the part of CSS listed below and nothing else. If the page already
exists in a browser, or needs positioned elements, transforms or JavaScript charts, use
[the full mode](./server.md): it copies what the browser shows.

**On this page:** [In an endpoint](#in-an-endpoint) ·
[Options](#options) ·
[Templates](#templates) ·
[What it supports](#what-it-supports) ·
[Fonts](#fonts) ·
[Security](#security) ·
[How close is it to a browser?](#how-close-is-it-to-a-browser)

## In an endpoint

```ts
// Next.js: app/api/invoice/[id]/route.ts
import { readFile } from 'node:fs/promises';
import { htmlToPdf } from '@kaisarsofi/html-to-pdf/lite';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const invoice = await loadInvoice((await params).id, req); // your code: check who may read it
  const html = await readFile('templates/invoice.html', 'utf8');
  const { bytes } = await htmlToPdf(html, { data: invoice });
  return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'application/pdf' } });
}
```

```ts
// Express
app.get('/invoice/:id', async (req, res) => {
  const { bytes } = await htmlToPdf(template, { data: await loadInvoice(req.params.id) });
  res.type('application/pdf').send(Buffer.from(bytes));
});
```

On Node, PDFs are written on [worker threads](./server.md#worker-threads), so a long one does not hold up your
other requests.

Four templates to start from, each with sample data, are in
[examples/lite](../examples/lite): invoice, quote, statement and itinerary.

## Options

| Option | |
|---|---|
| `data` | Fills `{{ }}` in the HTML (below). Without it, `{{` is ordinary text |
| `css` | More CSS, after the document's own `<style>` |
| `images` | Images by `src`: `{ 'logo.png': bytes }`, or `async (src) => bytes`. PNG, JPEG or SVG |
| `fonts`, `fallbackFonts` | `[{ family, bytes, weight?, style? }]`: TTF, OTF, WOFF or WOFF2, static or variable |
| `page` | Size, margins, header, footer and page numbers, as [everywhere else](./configuration.md) |
| `metadata`, `links`, `outline`, `tagged`, `protect` | As everywhere else |
| `limits` | `maxPages` (1,000), `maxImagePixels` (100 million) and `maxShapes` (20,000 elements in an SVG): raise, lower, or switch off with `Infinity`. See [limits](./limits.md#lite) |
| `pool` | `false` to write on the calling thread, or a pool of your own. See [worker threads](./server.md#worker-threads) |
| `maxPages` | The same as `limits.maxPages` |

`@page { size: A5; margin: 15mm }` in the CSS sets the page when `page` does not. The left margin is
used on both sides.

## Templates

| | |
|---|---|
| `{{name}}`, `{{customer.address.city}}` | A value, HTML-escaped. Missing values are empty |
| `{{{html}}}` | A value as HTML. Only for HTML you trust |
| `{{#each items}} … {{/each}}` | Repeats. Inside: the item's fields, `{{this}}`, `{{@number}}` (from 1), `{{@index}}` (from 0), `{{../total}}` |
| `{{#if paid}} … {{else}} … {{/if}}`, `{{#unless}}` | Zero, empty text and empty lists count as no |

Values are printed as given, so format money and dates first. Any other template engine, or React's
`renderToStaticMarkup`, works too: pass its HTML and leave `data` out.

## What it supports

| | |
|---|---|
| **HTML** | Headings, paragraphs, `div` and the sectioning elements, `span`, `b` `i` `u` `s` `small` `sub` `sup` `code` `mark`, links, lists (nested, numbered, `start`), `dl`, `blockquote`, `pre`, `hr`, `br`, tables, `img`, `center`, and the old table attributes (`width`, `align`, `valign`, `bgcolor`, `cellpadding`, `border`) |
| **Selectors** | Tag, class, id, attribute; descendant, `>`, `+`, `~`; `:first-child`, `:last-child`, `:only-child`, `:nth-child()`, `:nth-last-child()`, `:first-of-type`, `:last-of-type`, `:nth-of-type()`, `:empty`, `:not()`, `:root`. Specificity, `!important`, variables, `calc()`, `min()`, `max()`, `clamp()`, `@media print`, `@layer`. The CSS file Tailwind 3 writes works |
| **Text** | `font-family` `-size` `-weight` `-style`, small caps, `color`, `line-height`, `letter-spacing`, `word-spacing`, `text-align` (with justify), `text-indent`, `text-transform`, `text-decoration`, `white-space`, `vertical-align` |
| **Boxes** | `margin` (with collapsing and `auto`), `padding`, `border`, `border-radius`, `background-color`, `width`, `height`, `min-` and `max-`, `box-sizing`, `opacity`, `display: block`, `inline-block`, `none` |
| **Tables** | Column widths from the content, in px or in %; `colspan`, `rowspan`, `border-collapse`, `border-spacing`, `vertical-align`, `caption`; `thead` repeats on every page |
| **Flexbox** | Rows and columns, `gap`, `flex-grow` `-shrink` `-basis`, wrapping, `justify-content`, `align-items`, `align-self`, `order`, `margin: auto`. Cards in a row are equally tall |
| **Grid** | `grid-template-columns` `-rows` `-areas` with px, %, `fr`, `auto`, `minmax()`, `fit-content()`, `repeat()` with `auto-fill` and `auto-fit`; placement by line, `span`, name or area; `grid-auto-flow`, `-rows`, `-columns`; `gap`; `justify-` and `align-` `items`, `self` and `content` |
| **Gradients** | Linear, radial, conic and repeating, in several layers. Text with `background-clip: text` gets one colour, the average |
| **Shadows** | `box-shadow`, several at once, with blur and spread. Not `inset` |
| **SVG** | Inline or as an image, drawn as vectors with real text: shapes, paths, groups, transforms, `use` and `symbol`, `viewBox`, gradients, clip paths, `text` and `tspan`, dashes, CSS classes. Not masks, filters, patterns, markers or animations |
| **Pages** | `@page` size and margins, `break-before`, `break-after`, `break-inside: avoid`. Lines, short rows and images are never cut; a heading stays with what follows it |
| **Images** | PNG, JPEG and SVG, with `object-fit` and rounded corners. `overflow: hidden` with rounded corners cuts what is inside |
| **Units** | px, pt, pc, mm, cm, in, em, rem, % |

**Not supported:** floats, positioning, transforms (outside SVG), background images other than
gradients, inset shadows, `text-shadow`, form fields, subgrid, multiple columns, `::before` and `::after`, JavaScript,
`<link>` style sheets, right-to-left scripts. What was left out of your document is listed in
`warnings`; look at them once while you write a template. `::before`, `::after` and unknown properties
are skipped silently.

## Fonts

| `font-family` | Drawn with |
|---|---|
| Arial, Helvetica, `sans-serif`, `system-ui`, or none | Helvetica, which every PDF reader has: files of 4 KB |
| Times New Roman, `serif`; Courier New, `monospace` | Times; Courier |
| Inter | Inter, which comes with the package |
| Anything else | The font you pass in `fonts` or as `@font-face` with a `data:` URL; if there is none, the next family in the list, with a warning |

₹, Greek, Cyrillic, Vietnamese and Hindi need nothing: the bundled Noto Sans draws what the main font
can't. For Chinese, Japanese, Korean, Thai or symbols such as ✓, pass a font that has them in
`fallbackFonts`. Kerning is not applied.

## Security

- It never opens a file or a URL. An `img` is drawn only if its `src` is a `data:` URL or `images`
  returns bytes for it. If your function fetches, let it accept only addresses you expect.
- `{{value}}` is escaped, so a customer's name cannot add markup. `{{{value}}}` is not.
- Scripts are ignored; only http, https, mailto and tel links are kept.
- `limits` bound the pages, image pixels and SVG elements. If users write the HTML itself, limit its
  length too.

## How close is it to a browser?

The tests lay out 66 documents, the four templates among them, with this engine and with Chrome, and
every word must land within 2 px. Gradients, shadows and SVG are compared with Chrome as pictures. Differences to expect: no kerning, and Chrome may use another
font on your machine than the PDF does (Arial against Helvetica, say).

Measured on an Apple laptop: the invoice takes about 10 ms and is 4 KB; a table of 10,000 rows
(244 pages) takes 1.3 s.
