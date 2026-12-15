import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const dirOpen = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const base = mkdtempSync(join(tmpdir(), 'chvm-inert-roots.'));
try {
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  const preview = join(root, 'preview');
  const stable = join(root, 'ordinary');
  const nested = join(stable, 'nested');
  for (const path of [root, outside, preview, stable, nested]) mkdirSync(path, { mode: 0o700 });
  const marker = join(stable, 'marker');
  writeFileSync(marker, 'ordinary untouched\n', { mode: 0o600, flag: 'wx' });
  const alias = join(root, 'alias');
  symlinkSync('ordinary', alias);
  const a = openSync(root, dirOpen);
  const b = openSync(preview, dirOpen);
  const c = openSync(stable, dirOpen);
  const n = openSync(nested, dirOpen);
  const d = openSync(outside, dirOpen);
  const f = openSync(marker, constants.O_RDONLY | constants.O_NOFOLLOW);
  // Explicit follow only to model an already coalesced alias. The gate must reject by identity.
  assert.throws(() => openSync(alias, dirOpen), { code: /^(ENOTDIR|ELOOP)$/ });
  const aliased = openSync(alias, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    for (const [label, x, y, expected] of [
      ['distinct siblings', b, c, 0],
      ['same leaf through alias', aliased, c, 1],
      ['preview ancestor', c, n, 1],
      ['preview descendant', n, c, 1],
      ['held leaf outside anchor', d, b, 2],
      ['regular file handed in as root', f, c, 2],
      ['root itself used as managed home', a, c, 2],
    ]) {
      test(label, () => {
        const result = spawnSync('./held-root-walk', [], { encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe', a, x, y], env: { LC_ALL: 'C' },
          timeout: 3000, maxBuffer: 4096 });
        assert.ifError(result.error);
        assert.equal(result.signal, null);
        assert.equal(result.status, expected);
        assert.equal(result.stdout, '');
        assert.equal(result.stderr, '');
        assert.equal(readFileSync(marker, 'utf8'), 'ordinary untouched\n');
      });
    }
  } finally {
    after(() => {
      for (const fd of [a, b, c, n, d, f, aliased]) closeSync(fd);
      rmSync(base, { recursive: true, force: true });
    });
  }
} catch (err) {
  rmSync(base, {recursive:true,force:true});
  throw err;
}
