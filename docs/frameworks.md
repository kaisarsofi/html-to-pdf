# Using it with a framework

[Docs](./README.md) › Frameworks

Measuring a page needs the browser, so every setup below is the same idea: call it from an event
handler, on an element that is already on screen. For whole tasks (store, email, WhatsApp), see
[recipes.md](./recipes.md).

## React

The `/react` entry has a hook and a button. React 17 or later.

```tsx
import { PdfButton } from '@kaisarsofi/html-to-pdf/react';

export function Invoice() {
  return (
    <>
      <PdfButton target="#invoice" filename="invoice.pdf" busyLabel="Preparing…">
        Download PDF
      </PdfButton>
      <div id="invoice">{/* … */}</div>
    </>
  );
}
```

`PdfButton` is a `<button>`: any button prop passes through. It is disabled while working, marked
`data-pdf-hide` so it never appears in its own PDF, and calls `onDone(result)` or
`onError(error)`. `target` is a selector or a ref.

For your own button, or to upload the PDF instead of saving it, use the hook:

```tsx
import { usePdf } from '@kaisarsofi/html-to-pdf/react';

export function Report() {
  const pdf = usePdf<HTMLDivElement>({ page: { footer: 'Page {page} of {pages}' } });

  async function upload() {
    const result = await pdf.generate();
    if (result) await fetch('/api/reports', { method: 'POST', body: new Uint8Array(result.bytes) });
  }

  return (
    <>
      <button onClick={() => pdf.download('report.pdf')} disabled={pdf.busy} data-pdf-hide>
        {pdf.busy ? 'Preparing…' : 'Download PDF'}
      </button>
      <button onClick={upload} disabled={pdf.busy} data-pdf-hide>Save to account</button>
      {pdf.error && <p role="alert">{pdf.error.message}</p>}
      <div ref={pdf.ref}>{/* … */}</div>
    </>
  );
}
```

The hook's config is the default for every call; a call's own config is merged over it. Errors
are caught into `error` (the call resolves to `null`) and `status` is `'idle'`, `'working'`,
`'done'` or `'error'`. The element must be rendered and visible when you call: a `display: none`
element has no layout to copy.

### PDFs your server writes

The same hook sends the measured page to your server. `open` shows the PDF in a new tab, `request` returns
your server's answer:

```tsx
<button onClick={() => pdf.open('/api/invoices/42/pdf')} disabled={pdf.busy}>Open PDF</button>
```

See [server.md](./server.md) for the server's side.

For two buttons that each show their own state, give both hooks the same ref:

```tsx
const ref = useRef<HTMLDivElement>(null);
const saved = usePdf(config, ref);
const opened = usePdf(config, ref);
```

### Loading it only when needed

`/react` puts the library in the page's bundle, about 240 KB gzipped. `/react-lazy` has the same `usePdf` and
`PdfButton`, adds about 2 KB, and loads the rest the first time someone makes a PDF:

```tsx
import { usePdf } from '@kaisarsofi/html-to-pdf/react-lazy';
```

The trade: the first PDF waits for that download. On an iPhone with a slow connection, that first
`download()` may show the **Save PDF** box, because Safari only saves a file straight from a tap.

### Without the hook

Call `downloadPdf(ref.current, 'invoice.pdf')` from any click handler.

## Next.js

Mark the component `'use client'`. A top-level `import` is fine — nothing in this package
touches `window` or `document` at import time, so the module is safe to evaluate during the
server render. Only the *call* needs a browser.

```tsx
'use client';

import { useRef } from 'react';
import { downloadPdf } from '@kaisarsofi/html-to-pdf';

export default function SaveButton() {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <>
      <button onClick={() => ref.current && downloadPdf(ref.current, 'report.pdf')} data-pdf-hide>
        Download PDF
      </button>
      <div ref={ref}>{/* … */}</div>
    </>
  );
}
```

To keep the library out of the initial bundle, use [`/react-lazy`](#loading-it-only-when-needed), or import it
inside the handler:

```tsx
const { downloadPdf } = await import('@kaisarsofi/html-to-pdf');
```

### next/font

`next/font` fonts are embedded as they are, variable WOFF2 included, at the weights the page
uses. Nothing to configure. See [fonts.md](./fonts.md).

## Vue

```vue
<script setup>
import { ref } from 'vue';
import { downloadPdf } from '@kaisarsofi/html-to-pdf';

const root = ref(null);
</script>

<template>
  <button @click="downloadPdf(root, 'quote.pdf')" data-pdf-hide>Download PDF</button>
  <div ref="root"><!-- … --></div>
</template>
```

## Plain HTML, no bundler

```html
<script type="importmap">
  {
    "imports": {
      "pdf-lib": "https://esm.sh/pdf-lib@1.17.1",
      "@pdf-lib/fontkit": "https://esm.sh/@pdf-lib/fontkit@1.1.1"
    }
  }
</script>
<script type="module">
  import { downloadPdf } from 'https://esm.sh/@kaisarsofi/html-to-pdf';
  document.querySelector('#save').onclick = () => downloadPdf('#invoice', 'invoice.pdf');
</script>
```

The import map is needed because the package imports `pdf-lib` by bare name. A bundler
(Vite, webpack, Next.js, Rollup) resolves that for you and needs no import map.

## Server-side rendering

Measuring needs a real layout engine, so `generatePdf`, `downloadPdf` and `extractLayout` run in
the browser. Calling them during SSR fails because there is no `document`.

Writing the PDF can happen on your server. Call `openPdf()` or `requestPdf()` in the browser, and `storePdf()` or
`renderLayout()` from `@kaisarsofi/html-to-pdf/server` in a route handler. It needs
no browser and runs in Node, serverless functions and edge runtimes. For PDFs your server
starts itself, `pdfFromPage()` from `@kaisarsofi/html-to-pdf/headless` measures in a Playwright or
Puppeteer page. See [server.md](./server.md).
