// Writes a plugin folder and a bundle for the publish action's dry run:
//
//   node test/e2e/make-fixture.ts <dir> [--no-bundle]
//
// <dir>/archives/e2e-demo/{linux-x86_64,any}.zip, and <dir>/bundle.json
// naming them, unless --no-bundle (the workflow then attests them itself).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { makeBundle, makeZip, sha256 } from '../helpers.ts';

const [dir, flag] = process.argv.slice(2);
if (dir === undefined) throw new Error('usage: node test/e2e/make-fixture.ts <dir> [--no-bundle]');

const manifest = JSON.stringify({ id: 'e2e-demo', version: '0.0.1' });
const archives = {
  'linux-x86_64': makeZip({ 'celesta-plugin.json': manifest, 'bin/demo': 'linux' }, { deflate: true }),
  any: makeZip({ 'celesta-plugin.json': manifest, 'module.js': 'export {};' }),
};

const folder = join(dir, 'archives', 'e2e-demo');
mkdirSync(folder, { recursive: true });
for (const [target, data] of Object.entries(archives)) writeFileSync(join(folder, `${target}.zip`), data);
if (flag !== '--no-bundle') writeFileSync(join(dir, 'bundle.json'), makeBundle(Object.values(archives).map(sha256)));
