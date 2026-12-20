// Bundles the library into one self-contained ES module (pdf-lib, fontkit and the bundled fonts
// inlined), so a page can load it with a single <script type="module"> and no import map.
// Used by the browser test harness, and by the Playwright adapter to inject the library into a page.
//
//   node scripts/build-browser-bundle.mjs [outfile [entry]]
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// [entry, outfile, format]. With no argument, builds what the package ships: the measure-only
// script that pdfFromPage() injects. With an outfile, builds the whole library there (tests).
const targets = process.argv[2]
  ? [[process.argv[3] ? path.resolve(process.argv[3]) : path.join(root, 'src', 'index.ts'), process.argv[2], 'esm']]
  : [[path.join(root, 'src', 'headless', 'page-entry.ts'), path.join(root, 'dist', 'headless', 'measure.js'), 'iife']];
const require = createRequire(path.join(root, 'package.json'));

// Resolve packages the way Node does, from this package's node_modules. esbuild would otherwise
// honour a Yarn Plug'n'Play manifest found in any parent folder, which does not list our deps.
const nodeResolve = {
  name: 'node-resolve',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) => {
      const req = args.importer ? createRequire(args.importer) : require;
      const pkg = args.path.startsWith('@')
        ? args.path.split('/').slice(0, 2).join('/')
        : args.path.split('/')[0];
      if (args.path === pkg) {
        // Prefer the ES build, then whatever `main` says.
        let pkgJsonPath;
        try {
          pkgJsonPath = req.resolve(`${pkg}/package.json`);
        } catch {
          return { path: req.resolve(pkg) };
        }
        const pkgJson = req(pkgJsonPath);
        const browser = typeof pkgJson.browser === 'string' ? pkgJson.browser : null;
        const entry = pkgJson.module ?? browser ?? pkgJson.main ?? 'index.js';
        return { path: path.join(path.dirname(pkgJsonPath), entry) };
      }
      return { path: req.resolve(args.path) };
    });
  },
};

for (const [entry, outfile, format] of targets) {
await build({
  plugins: [nodeResolve],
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
