# How it works

[Docs](./README.md) › How it works

Most browser HTML-to-PDF tools take one of two routes, and both have a characteristic
failure:

- **Screenshot tools** (`html2canvas` + `jsPDF`) rasterise the element into one tall image
  and slice it at fixed heights. The slice is blind, so it cuts through a line of text or a
  table row, and the output is a picture — text cannot be selected or searched, and it
  blurs when zoomed or printed.
- **Browser print engines** (`window.print()`, Puppeteer's `page.pdf()`) paginate with an
  internal algorithm you cannot inspect or steer, which has long-standing layout bugs, and
  Puppeteer needs a headless browser process you have to run and pay for somewhere.

This package measures first and draws second, in the page you are already on.

## The passes

1. **Render.** The element is cloned into a hidden frame laid out at a desktop viewport
   width in the light theme. This is why the PDF looks the same whether the reader is on a
   1024px laptop, a phone, or in dark mode — the output never depends on the reader's
   window. (`render: false` skips this and uses the element as it sits on screen.)

2. **Extract.** The clone is walked and every visible piece becomes a drawing primitive with
   its real measured geometry: text runs with their font, size, weight and colour;
   backgrounds, gradients, borders and rounded corners; images; inline SVG; link rectangles;
   transforms, clip paths and shadows. Geometry comes from `getBoundingClientRect()` and the
   `Range` API, so the numbers are the browser's own layout, not a guess.

3. **Break.** Break positions are chosen from the measured geometry — a page ends at a
   position no line, row, image or card straddles. Nothing is cut, and a page is only closed
   when the next piece genuinely does not fit, so there is no unexplained blank space either.
   CSS `break-before` / `break-after: page` force a break; a heading stays with the line after
   it; a paragraph keeps at least two lines on each side of a break (orphans and widows); a
   table that continues onto a new page gets its `<thead>` repeated at the top, with room
   reserved for it. The page size and margins come from the config, or else from the
   stylesheet's `@page` rule. `previewPageBreaks()` runs this step on the live page and draws
   the result. This is the default. `page.mode: 'continuous'` skips the step entirely and
   makes one page exactly as tall as the document.

4. **Write.** Primitives are drawn into a real PDF with `pdf-lib`: vector shapes, embedded
   font subsets, embedded images, link annotations (to the web, or to a page of the document),
   headers and footers, a bookmark outline from the headings, and the document's properties.
   Text stays selectable, searchable and crisp at any zoom, because it is text — not pixels.

## Running it on a server

Steps 1 and 2 need a real layout engine to answer "where did this actually end up?". That is the
whole premise: measure what the browser did rather than reimplement CSS. So measuring always
happens in a browser.

Steps 3 and 4 need nothing but the measurements. `extractLayout()` stops after step 2 and returns
the measurements as JSON, with the images and fonts they need inside. The JSON is compact: each
text style is sent once and words refer to it by number, repeated borders, corners and colours
are shared the same way, and coordinates are rounded to a thousandth of a pixel. `renderLayout()` runs steps
3 and 4 on that JSON in any JavaScript runtime. `generatePdf` is the two run back to back, so a
PDF written on a server is the same PDF the browser would have written.

When no user's browser is involved, `pdfFromPage()` runs steps 1 and 2 in a headless page you
provide and steps 3 and 4 in Node. See [server.md](./server.md).

## Fallbacks, never failures

A font that cannot be embedded, an image the browser will not let the page read, a CSS
feature that can only be approximated — none of these throw. They come back in `warnings`
and `notes` so you get a PDF plus an honest account of what differs. See
[configuration.md](./configuration.md#result).
