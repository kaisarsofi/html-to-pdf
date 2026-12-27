# Security policy

## Supported versions

Fixes go into the latest release of `@kaisarsofi/html-to-pdf`. Please upgrade before reporting.

## Reporting a vulnerability

Please do not open a public issue. Report it privately with
[GitHub's vulnerability reporting](https://github.com/kaisarsofi/html-to-pdf/security/advisories/new).

Include the version, the entry point you use (for example `/server` or `/lite`), and the smallest input
that shows the problem. You can expect a reply within a week. Please give a fix time to be released
before disclosing the problem; you will be credited unless you prefer not to be.

## What counts

- A layout, HTML, image or font that crashes or hangs a server, or gets past `limits`.
- A layout that makes a server fetch a URL, read a file or use options only the server may set.
- Script or unsafe links ending up in a PDF.

## Known limits

- A layout sent by a browser is that user's own content. `data-pdf-field` replaces the text you name, but
  it is not tamper-proof. Build documents others must trust from your own data.
- `pdfFromPage()` runs HTML in a real browser. If users write that HTML, block the requests you do not
  expect.
- `limits` do not bound the time needed to parse a hostile font.

[How server input is checked](./docs/server.md#the-layout-is-untrusted-input)
