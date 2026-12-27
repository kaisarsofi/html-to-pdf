// Removes what earlier builds generated, so that a file no longer made cannot stay behind and be
// published: the compiled package, and the font modules build-fonts.mjs writes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const dir of ['dist', 'src/fonts/data']) fs.rmSync(path.join(root, dir), { recursive: true, force: true });
