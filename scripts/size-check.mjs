// Bundles each entry point the way an app's bundler would (minified, dependencies included, the
// bundled fonts left as lazy chunks) and fails if any is over its budget, gzipped.
//
//   node scripts/size-check.mjs
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { nodeResolve } from './node-resolve.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// gzipped KB loaded before the first PDF (fontkit and the bundled fonts load lazily, only when a
// document needs them). Raise one only on purpose, and say why in the commit.
// 0.5.0: raised for form controls, list markers, ::before/::after, any-script text and WOFF2 /
// variable fonts, vertical text, text-shadow and iframes, which all run in the page.
const BUDGETS = {
  'main (browser)': ['src/index.ts', 240],
  'server': ['src/server.ts', 210],
  'react': ['src/react.ts', 235],
  'react-lazy': ['src/react-lazy.ts', 5],
  'lite': ['src/lite.ts', 230],
  'injected measure script': ['src/headless/page-entry.ts', 35],
};

const outdir = path.join(root, 'test', 'browser', '.cache', 'size');
let failed = false;
for (const [name, [entry, budget]] of Object.entries(BUDGETS)) {
  fs.rmSync(outdir, { recursive: true, force: true });
  const result = await build({
    entryPoints: [entry],
    absWorkingDir: root,
    outdir,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    minify: true,
    metafile: true,
    plugins: [nodeResolve({ external: ['react', 'react-dom'] })],
    logLevel: 'error',
  });
  // The entry chunk and everything it imports statically: what loads before the first PDF.
  const outputs = result.metafile.outputs;
  // (esbuild marks lazily imported chunks as entry points too: match the entry itself)
  const entryOut = Object.keys(outputs).find((o) => outputs[o].entryPoint === entry);
  const seen = new Set();
  const visit = (o) => {
    if (seen.has(o)) return;
    seen.add(o);
    for (const imp of outputs[o].imports) if (imp.kind === 'import-statement' && outputs[imp.path]) visit(imp.path);
  };
  visit(entryOut);
  const gz = [...seen].reduce((n, o) => n + zlib.gzipSync(fs.readFileSync(path.join(root, o))).length, 0) / 1024;
  const ok = gz <= budget;
  failed ||= !ok;
  console.log(`${ok ? 'ok  ' : 'OVER'} ${name.padEnd(26)} ${gz.toFixed(1).padStart(6)} KB gzipped (budget ${budget} KB)`);
}
fs.rmSync(outdir, { recursive: true, force: true });
if (failed) process.exit(1);
