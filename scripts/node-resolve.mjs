// An esbuild plugin that resolves packages the way Node does, from this package's node_modules.
// esbuild would otherwise honour a Yarn Plug'n'Play manifest found in any parent folder, which does
// not list our dependencies. `external` names packages to leave unbundled (peer dependencies).
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function nodeResolve({ external = [] } = {}) {
  const rootRequire = createRequire(path.join(root, 'package.json'));
  return {
    name: 'node-resolve',
    setup(b) {
      // (`#` names are the package's own `imports`, which esbuild resolves by platform)
      b.onResolve({ filter: /^[^./#]/ }, (args) => {
        if (args.path.startsWith('node:')) return undefined; // Node's own: esbuild knows what to do
        const pkg = args.path.startsWith('@')
          ? args.path.split('/').slice(0, 2).join('/')
          : args.path.split('/')[0];
        if (external.includes(pkg)) return { path: args.path, external: true };
        const req = args.importer ? createRequire(args.importer) : rootRequire;
        if (args.path === pkg) {
          // Prefer the ES build, then whatever `main` says.
          let pkgJsonPath;
          try {
            pkgJsonPath = req.resolve(`${pkg}/package.json`);
          } catch {
            return { path: req.resolve(pkg) }; // package.json hidden by "exports"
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
}
