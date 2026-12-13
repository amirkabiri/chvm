import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(import.meta.url);
const requireTsupDependency = createRequire(req.resolve('tsup'));
const { build } = requireTsupDependency('esbuild');
const [out] = process.argv.slice(2);
if (process.argv.length !== 3) throw new Error('Provide a synthetic output path.');
await build({
  entryPoints: [fileURLToPath(new URL('./storage-fixture.mts', import.meta.url))],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: resolve(out),
});
