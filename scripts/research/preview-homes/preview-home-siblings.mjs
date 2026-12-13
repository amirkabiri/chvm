import assert from 'node:assert/strict';
import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, normalize } from 'node:path';

// Read-only prototype for #344. Existing POSIX directories only. This is a
// point-in-time observation, not an open handle or permission to write. A real
// integration needs mount/alias checks and handle-held admission through any
// mutation. This does not establish those guarantees.
export async function inspectPreviewHomeSiblings(usual, preview) {
  assert.ok(typeof process.getuid === 'function', 'POSIX preview-home proof is unavailable');
  assert.ok(isAbsolute(usual) && isAbsolute(preview) &&
    normalize(usual) === usual && normalize(preview) === preview, 'Expected absolute normalized homes');
  const [realUsual, realPreview] = await Promise.all([realpath(usual), realpath(preview)]);
  assert.ok(realUsual === usual && realPreview === preview, 'Home aliases are not admitted');
  assert.ok(usual !== preview && dirname(usual) === dirname(preview),
    'Preview needs a distinct sibling home');
  const [regular, early, parent] = await Promise.all([
    stat(usual, { bigint: true }), stat(preview, { bigint: true }),
    stat(dirname(preview), { bigint: true }),
  ]);
  assert.ok(regular.isDirectory() && early.isDirectory() && parent.isDirectory(),
    'Existing directories are required');
  assert.ok(early.ino > 0n && regular.ino > 0n && early.dev === regular.dev &&
    early.dev === parent.dev && early.ino !== regular.ino,
    'Expected independent home identities on the same volume');
  assert.ok(early.uid === BigInt(process.getuid()) && (early.mode & 0o7777n) === 0o700n,
    'Preview home must be owned and private');
  return Object.freeze({ distinctCanonicalSiblingSnapshot: true });
}
