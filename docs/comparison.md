# Comparison

[Docs](./README.md) › Comparison

How this package differs from the other ways to make a PDF from JavaScript, where they are the better
choice, and what each one measured on the same documents.

## In one minute

- **What only this package does:** the user's browser measures the page, and *your server* writes the PDF
  with no Chrome there. The other tools that copy a live page write the PDF in the browser too, or need a
  headless Chrome.
- **What it shares with others:** real text and vector shapes, page breaks that respect rows and lines,
  repeated table headers, headers and footers. Several tools do these well.
- **What it does not do:** fillable form fields, PDF/A, editing an existing PDF.

## Feature by feature

| | This package | html2pdf.js | dompdf.js | SnapDOM PDF | react-pdf | pdfmake | Puppeteer, Playwright |
|---|---|---|---|---|---|---|---|
| You give it | Your page, or an HTML string | Your page | Your page | Your page | Its own React components | A JavaScript object | Any page |
| Text in the PDF | Text | A picture | Text | Text where it can use the web font, a picture with hidden text elsewhere | Text | Text | Text |
| Works in the user's browser | Yes | Yes | Yes | Yes | Yes | Yes | No |
| Works on a server without Chrome | Yes: [two ways](./server.md) | No | No | No | Yes | Yes | No |
| Same PDF from browser and server | Yes | – | – | – | Yes | Yes | – |
| [Values the server fills in](./server.md#values-only-the-server-decides) on the user's page | Yes | No | No | No | – | – | – |
| Rows and lines kept whole at a page break | Yes | Optional | Yes | Yes | Yes | Yes | Yes |
| Repeats table headers | Yes | No | Yes | Yes | You mark them `fixed` | Yes | Yes |
| Tagged for screen readers | Optional | No | Yes | Yes | Not listed | Not listed | Yes |
| Password | Yes | Through jsPDF | Yes | Yes | Yes | Yes | No |
| Fillable form fields | No | No | Yes | Yes | Yes | Not listed | No |
| PDF/A | No | No | Yes | No | Yes | Yes | No |
| License | MIT | MIT | MIT | MIT | MIT | MIT | Apache-2.0 |

"–" means the question does not apply. "Not listed" means its documentation does not mention it.
Everything about the others comes from their own documentation, read in December 2026. Something wrong or out of date? Please open an issue.

## Which one should I use?

| Your case | Use |
|---|---|
| A page your users see, saved as a PDF | **This package**, dompdf.js or SnapDOM PDF |
| The same, but the PDF is made, stored or emailed by your server | **This package** |
| Invoices or statements from your own HTML, on a server, with no browser | **This package** ([lite](./lite.md)); or react-pdf or pdfmake if you prefer their formats to HTML |
| Documents of thousands of pages, made in the browser | dompdf.js |
| Fillable forms | SnapDOM PDF, dompdf.js or react-pdf |
| Archiving to PDF/A | pdfmake, react-pdf, dompdf.js or [Gotenberg](https://github.com/gotenberg/gotenberg) |
| Any website, any CSS, and you already run Chrome | Puppeteer or Playwright |
| Editing, merging or filling existing PDFs | [pdf-lib](https://github.com/Hopding/pdf-lib), which this package is built on |
| A picture is enough | html2pdf.js |

## Measured

The nine [example documents](../examples/), each made by this package (0.5.0), by
[dompdf.js](https://github.com/lmn1919/dompdf.js) 2.1.0, [SnapDOM PDF](https://github.com/zumerlab/snapdom-pdf) 1.2.0, [jsPDF html()](https://github.com/parallax/jsPDF) 4.2.1, [html2pdf.js](https://github.com/eKoopmans/html2pdf.js) 0.14.0
and by Chrome's own print-to-PDF (`page.pdf()`, which Puppeteer, Playwright and Gotenberg use), Chromium 161.0.8219.4.
Every tool got the same element on A4, with 36 pt margins where it has that option, and its default settings otherwise.

|  | This package | dompdf.js | SnapDOM PDF | jsPDF `html()` | html2pdf.js | Chrome `page.pdf()` |
|---|---|---|---|---|---|---|
| Words you can select and search | 100% | 98% | 100% | 98% | 0% | 99% |
| Text drawn as letters, not as a picture | 100% | 100% | 24% | 100% | 0% | 100% |
| Size of the 9 PDFs together | 215 KB | 1.3 MB | 5.4 MB | 4.9 MB | 8.4 MB | 708 KB |
| Average time for one | 96 ms | 25 ms | 378 ms | 134 ms | 157 ms | 24 ms |

Measured on 2026-12-25, darwin arm64, Node v22.23.2, one run each. Times are inside
the page; Chrome's is the `page.pdf()` call alone, without starting a browser or loading the page.
Run it yourself with `npm run compare`: the numbers depend on the machine.

## How to read the numbers

- **Selectable text.** html2pdf.js puts a picture of the page in the PDF, so nothing can be selected,
  searched or read by a screen reader. All the others can.
- **Letters or picture.** Text drawn as letters stays sharp at any zoom and in print. SnapDOM PDF draws
  letters where the page has a web font, and elsewhere shows a picture with invisible text over it, so
  what you select is right but what you see is an image.
- **Speed.** dompdf.js and Chrome are faster than this package on these documents. This package lays out a
  hidden desktop-width copy of the page first, so a phone gets the same PDF as a laptop.
- **Chrome's time leaves out Chrome.** A server has to install, start and keep one: about 210 MB on disk for
  Playwright's headless shell on the machine used here.
- **Pages are not a score.** This package fits the desktop layout to the page, so its text is smaller and
  it needs fewer pages. Set `render: { contentWidth: 700 }` for larger text.
- **Numbers do not show looks.** `npm run compare -- some-folder` keeps every PDF, so you can put them side by
  side. Better still, try your own page.

## Per document

### Words you can select

| Document | This package | dompdf.js | SnapDOM PDF | jsPDF `html()` | html2pdf.js | Chrome `page.pdf()` |
|---|---|---|---|---|---|---|
| fonts | 100% | 100% | 100% | 100% | 0% | 99% |
| images | 100% | 100% | 100% | 100% | 0% | 100% |
| invoice | 100% | 91% | 100% | 95% | 0% | 100% |
| lists-and-cards | 100% | 100% | 100% | 100% | 0% | 98% |
| long-text | 100% | 100% | 100% | 100% | 0% | 99% |
| oversized | 100% | 100% | 100% | 100% | 0% | 97% |
| report | 100% | 100% | 100% | 100% | 0% | 99% |
| statement | 100% | 94% | 100% | 88% | 0% | 100% |
| tables | 100% | 100% | 100% | 100% | 0% | 100% |

### Text drawn as letters

| Document | This package | dompdf.js | SnapDOM PDF | jsPDF `html()` | html2pdf.js | Chrome `page.pdf()` |
|---|---|---|---|---|---|---|
| fonts | 100% | 100% | 38% | 100% | 0% | 100% |
| images | 100% | 100% | 0% | 100% | 0% | 100% |
| invoice | 100% | 100% | 85% | 100% | 0% | 100% |
| lists-and-cards | 100% | 100% | 0% | 100% | 0% | 100% |
| long-text | 100% | 100% | 0% | 100% | 0% | 100% |
| oversized | 100% | 100% | 0% | 100% | 0% | 100% |
| report | 100% | 100% | 0% | 100% | 0% | 100% |
| statement | 100% | 100% | 90% | 100% | 0% | 100% |
| tables | 100% | 100% | 0% | 100% | 0% | 100% |

### Pages

| Document | This package | dompdf.js | SnapDOM PDF | jsPDF `html()` | html2pdf.js | Chrome `page.pdf()` |
|---|---|---|---|---|---|---|
| fonts | 1 | 1 | 1 | 1 | 1 | 1 |
| images | 1 | 2 | 2 | 2 | 2 | 2 |
| invoice | 1 | 1 | 1 | 1 | 1 | 2 |
| lists-and-cards | 3 | 4 | 4 | 4 | 4 | 4 |
| long-text | 3 | 5 | 5 | 5 | 5 | 5 |
| oversized | 2 | 3 | 3 | 3 | 3 | 3 |
| report | 1 | 1 | 1 | 1 | 1 | 1 |
| statement | 2 | 2 | 2 | 2 | 2 | 3 |
| tables | 2 | 3 | 3 | 3 | 3 | 3 |

### File size

| Document | This package | dompdf.js | SnapDOM PDF | jsPDF `html()` | html2pdf.js | Chrome `page.pdf()` |
|---|---|---|---|---|---|---|
| fonts | 12 KB | 8 KB | 164 KB | 89 KB | 357 KB | 94 KB |
| images | 46 KB | 56 KB | 344 KB | 748 KB | 407 KB | 78 KB |
| invoice | 21 KB | 412 KB | 320 KB | 417 KB | 353 KB | 108 KB |
| lists-and-cards | 13 KB | 29 KB | 904 KB | 413 KB | 1.5 MB | 45 KB |
| long-text | 21 KB | 38 KB | 1.8 MB | 768 KB | 3.1 MB | 32 KB |
| oversized | 41 KB | 31 KB | 468 KB | 801 KB | 681 KB | 69 KB |
| report | 6 KB | 12 KB | 245 KB | 117 KB | 404 KB | 39 KB |
| statement | 36 KB | 664 KB | 577 KB | 1.2 MB | 734 KB | 203 KB |
| tables | 18 KB | 96 KB | 640 KB | 428 KB | 1001 KB | 41 KB |

### Time

| Document | This package | dompdf.js | SnapDOM PDF | jsPDF `html()` | html2pdf.js | Chrome `page.pdf()` |
|---|---|---|---|---|---|---|
| fonts | 176 ms | 46 ms | 265 ms | 108 ms | 127 ms | 36 ms |
| images | 60 ms | 25 ms | 232 ms | 137 ms | 124 ms | 9 ms |
| invoice | 178 ms | 32 ms | 230 ms | 117 ms | 130 ms | 44 ms |
| lists-and-cards | 41 ms | 17 ms | 491 ms | 123 ms | 169 ms | 7 ms |
| long-text | 46 ms | 14 ms | 667 ms | 145 ms | 210 ms | 6 ms |
| oversized | 43 ms | 16 ms | 305 ms | 125 ms | 136 ms | 15 ms |
| report | 27 ms | 15 ms | 157 ms | 94 ms | 107 ms | 5 ms |
| statement | 249 ms | 38 ms | 423 ms | 163 ms | 179 ms | 81 ms |
| tables | 42 ms | 28 ms | 635 ms | 192 ms | 230 ms | 14 ms |
