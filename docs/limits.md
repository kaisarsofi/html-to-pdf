# Limits

[Docs](./README.md) › Limits

Every limit has a safe default, and you can raise it, lower it, or switch it off with `Infinity`. They
protect the server that writes the PDF, so they are set there: nothing a browser sends can change them.

```ts
import { createPdfHandler, DEFAULT_LIMITS } from '@kaisarsofi/html-to-pdf/server';

export const POST = createPdfHandler({
  limits: { maxPages: 5000, maxImageBytes: 2 * DEFAULT_LIMITS.maxImageBytes, maxPrims: Infinity },
});
```

What you leave out keeps its default. A negative number, `NaN` or anything that is not a number throws a
`RangeError` naming the option. A page over a limit throws `LayoutError` (a `400` from the handlers), and
the message names the limit to raise:

```
html-to-pdf: invalid layout: drawing operations: 240112, more than the limit of 200000; raise limits.maxPrims
```

**On this page:** [limits](#limits) ·
[The endpoint](#the-endpoint) ·
[Lite](#lite) ·
[In the browser](#in-the-browser) ·
[Examples](#examples) ·
[What cannot be raised](#what-cannot-be-raised)

## `limits`

Accepted by `renderLayout`, `storePdf`, `validateLayout`, `createPdfHandler`, `nodePdfHandler`,
`createPdfResponder` and `pdfFromPage`. `DEFAULT_LIMITS` holds the defaults.

| Limit | Default | Counts |
|---|---|---|
| `maxLayoutBytes` | 50 MB (`52_428_800`) | The page's JSON once unpacked, when given as bytes. Images and fonts are inside it, a third larger than their files. |
| `maxPages` | `1_000` | Pages of the PDF. |
| `maxWidth` | `20_000` | Width of the document, in CSS px. |
| `maxHeight` | `2_000_000` | Height of the document, in CSS px. |
| `maxPrims` | `200_000` | Drawing operations: about one for each word, box, border and image. |
| `maxShapes` | `20_000` | Shapes in one vector drawing (an SVG). |
| `maxEntries` | `100_000` | Entries in each other list: text styles, fields, headings, link targets, forced page breaks, repeated table headers, keywords, lines of one paragraph. |
| `maxTextLength` | `10_000` | Characters in one unbroken piece of text, or in one value of `fields`. |
| `maxLabelLength` | `2_000` | Characters in each title, heading, header, footer, watermark, alt text or metadata value. |
| `maxLinkLength` | `4_000` | Characters in a link's address. |
| `maxImageBytes` | 50 MB (`52_428_800`) | All images together. |
| `maxImagePixels` | `100_000_000` | All PNG images together, once decoded. A small PNG can claim to be 20000 × 20000 pixels. |
| `maxFonts` | `64` | Font files the page brings. |
| `maxFontBytes` | 30 MB (`31_457_280`) | All those font files together. |
| `maxUnpackedFontBytes` | 200 MB (`209_715_200`) | One WOFF or WOFF2 font once unpacked. |

A long report usually meets `maxPrims`, `maxPages` and `maxLayoutBytes` first; raise those together.

## The endpoint

| Option | Default | Of |
|---|---|---|
| `maxBodyBytes` | 30 MB (`31_457_280`) | The handlers: the body as sent, gzipped. Larger gets `413`. |
| `concurrency` | `4` | The handlers: PDFs written at once. At least 1. With a `pool` of your own, as many as it has threads. |
| `maxQueue` | `64` | The handlers: requests waiting for a turn. Past it, `503`. `0` for no queue. |
| `createPdfPool({ maxQueue, timeoutMs, maxMemoryMb })` | `64`, 60 s, Node's own | [Worker threads](./server.md#worker-threads): PDFs waiting, time for one, and heap of each thread. |
| `acceptLayouts(fastify, maxBytes)` | 30 MB | Fastify's own limit, for measured pages only. |
| `pdfFileName(title, fallback, maxLength)` | `100` | Characters before `.pdf`. |

`limits` on a handler apply to every request. `options(request)` can return its own `limits`, which win one
by one, so a signed-in user can have more pages than a visitor.

Your framework, proxy or host may have a body limit of its own that nothing here can raise.

## Lite

`htmlToPdf` takes `limits` with the three that apply when the HTML is yours:

| Limit | Default | Past it |
|---|---|---|
| `maxPages` | `1_000` | `LayoutError`. The older top-level `maxPages` option still works; `limits.maxPages` wins. |
| `maxImagePixels` | `100_000_000` | Pixels of one image. It is left out, with a warning. |
| `maxShapes` | `20_000` | Elements drawn of one SVG. The rest are left out, with a warning. |

## In the browser

There are no limits on the document in the browser: it is the user's own computer. Two options decide when
something is drawn as a picture, and take `Infinity` too:

| Option | Default | |
|---|---|---|
| `images.maxSvgShapes` | `600` | An `<svg>` with more shapes is embedded as a picture. |
| `images.maxWordPictures` | `5_000` | Words drawn as pictures because no font may have their characters. The rest may show as `?`. |

## Examples

**A small public endpoint.** Anyone can call it, so it does little work for each request:

```ts
export const POST = createPdfHandler({
  maxBodyBytes: 2_000_000,
  concurrency: 2,
  maxQueue: 10,
  limits: { maxPages: 10, maxPrims: 20_000, maxLayoutBytes: 8_000_000, maxImagePixels: 20_000_000 },
});
```

**An internal one for very long reports.** Only your own staff can call it:

```ts
app.post('/reports/pdf', nodePdfHandler({
  authorize: (req) => !!req.user?.isStaff,
  maxBodyBytes: 200_000_000,
  concurrency: 1, // each may take a lot of memory
  limits: { maxPages: 20_000, maxPrims: 5_000_000, maxHeight: Infinity, maxLayoutBytes: 500_000_000 },
}));
```

Switch a limit off only where you trust whoever sends the page. A few KB can then ask for gigabytes of
memory. Whatever you set, a layout must fit in one JavaScript string: about 500 million characters in Node.

## What cannot be raised

- **A page side of 14,400 points** (200 inches). That is the PDF format's own limit. In `continuous` mode a
  longer document is split into several tall pages. Page sizes, margins and font sizes stay within it.
- **What makes a layout valid**: known drawing types, finite numbers, field names of up to 100 letters,
  digits, `_`, `-` and `.`, and clips and transforms nested at most 512 deep.
- **Lite's guards**: elements nested 250 deep, and grids with 1,000 written columns or rows. Rows added by
  the content are not counted.
