# Release checklist

[Docs](./README.md) › Releasing

1. **Raise the version whenever output changes**, in `package.json` and `src/version.ts` (a test compares
   them). `pdfKey`, `storePdf` and the handlers' `key` include the version: a stored PDF is found again
   until it changes. A fix that alters any PDF but keeps the version leaves every user with their old files.
2. Date the version in `CHANGELOG.md`, and say there if output changed, as stored PDFs are then written again.
3. `npm run test:all`, the same with `HTML_TO_PDF_BROWSER=webkit`, `npm run typecheck` and `npm run size`.
4. `npm pack --dry-run`: about 1.1 MB. The build clears `dist` and `src/fonts/data` first, so nothing left
   from an older build is published.
5. Check that the pictures in `docs/media` still show the current API.
6. Merge to `main` with CI green.
7. Create a GitHub release named `v<version>`, with that version's part of the changelog as its text. The
   workflow checks that the tag matches `package.json`, tests, and publishes to npm. It needs the `NPM_TOKEN`
   secret; without it, run `npm publish --access public` from a clean checkout of `main`.

**A beta first:** set the version to `x.y.z-beta.0` (raise the last number for each new beta) and publish
with `npm publish --tag beta`, so `npm install` keeps giving the stable version. Try it in a real app with
`npm install @kaisarsofi/html-to-pdf@beta`, then release `x.y.z` with the steps above.

8. Point the version's link at the end of `CHANGELOG.md` to its npm page.
