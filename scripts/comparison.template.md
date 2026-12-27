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

<!-- measured -->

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

<!-- per document -->
