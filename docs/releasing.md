# Release checklist

1. **Raise the version whenever output changes**, in `package.json` and `src/version.ts` (a test compares
   them). `pdfKey`, `storePdf` and the handlers' `key` include the version: a stored PDF is found again
   until it changes. A fix that alters any PDF but keeps the version leaves every user with their old files.
2. Date the version in `CHANGELOG.md`, and say there if output changed, as stored PDFs are then written again.
3. `npm run test:all`, the same with `HTML_TO_PDF_BROWSER=webkit`, `npm run typecheck` and `npm run size`.
4. `npm pack --dry-run`: about 1.1 MB. The build clears `dist` and `src/fonts/data` first, so nothing left
   from an older build is published.
5. Check that the pictures in `docs/media` still show the current API.
6. Create a GitHub release named `v<version>`. The workflow tests and publishes it.
