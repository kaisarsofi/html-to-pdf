// Bundles the library into one self-contained ES module (pdf-lib, fontkit and the bundled fonts
// inlined), so a page can load it with a single <script type="module"> and no import map.
// Used by the browser test harness, and by the Playwright adapter to inject the library into a page.
//
//   node scripts/build-browser-bundle.mjs [outfile [entry]]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { nodeResolve } from './node-resolve.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// [entry, outfile, format]. With no argument, builds what the package ships: the measure-only
// script that pdfFromPage() injects. With an outfile, builds the whole library there (tests).
const targets = process.argv[2]
  ? [[process.argv[3] ? path.resolve(process.argv[3]) : path.join(root, 'src', 'index.ts'), process.argv[2], 'esm']]
  : [[path.join(root, 'src', 'headless', 'page-entry.ts'), path.join(root, 'dist', 'headless', 'measure.js'), 'iife']];

for (const [entry, outfile, format] of targets) {
await build({
  plugins: [nodeResolve()],
  entryPoints: [entry],
  outfile,
  bundle: true,
  format,
  platform: 'browser',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});
console.log(`wrote ${path.relative(root, outfile)}`);
}
