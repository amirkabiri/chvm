import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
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


// A separate read-only negative control. Holding directory descriptors pins
// the observed objects, not their pathnames. Recheck refuses observable
// pathname substitution after admission; it does not authorize a later path
// write, provide an atomic multi-path snapshot, prove mount identity, or
// detect a rename that was reverted before observation.
export async function holdPreviewHomeSiblings(usual, preview) {
  const noFollow = constants.O_NOFOLLOW;
  const directory = constants.O_DIRECTORY;
  assert.ok(typeof process.getuid === 'function' &&
    typeof noFollow === 'number' && noFollow !== 0 &&
    typeof directory === 'number' && directory !== 0,
  'POSIX held-home proof is unavailable');
  await inspectPreviewHomeSiblings(usual, preview);
  const names = [dirname(preview), usual, preview];
  const held = [];
  let closed = false;

  const same = (left, right) => left.isDirectory() && right.isDirectory() &&
    left.ino > 0n && left.ino === right.ino && left.dev === right.dev;
  const close = async () => {
    if (closed) return;
    closed = true;
    await Promise.all(held.map(handle => handle.close()));
  };
  const recheck = async () => {
    assert.ok(!closed, 'Home observation was closed');
    const observations = [];
    for (const [index, name] of names.entries()) {
      // A no-follow open rejects a substituted leaf during acquisition. A
      // no-follow name observation plus canonicalization catches later aliases.
      const item = await held[index].stat({ bigint: true });
      const current = await lstat(name, { bigint: true });
      assert.ok(same(item, current) && await realpath(name) === name,
        'A home name no longer identifies its held directory');
      observations.push(item);
    }
    const [parent, stable, early] = observations;
    assert.ok(stable.dev === parent.dev && early.dev === parent.dev && stable.ino !== early.ino,
      'Held home identities are not distinct on the same volume');
    assert.ok(early.uid === BigInt(process.getuid()) && (early.mode & 0o7777n) === 0o700n,
      'Held preview home is no longer owned and private');
    return Object.freeze({ heldSiblingNamesMatch: true });
  };

  try {
    for (const name of names) {
      held.push(await open(name, constants.O_RDONLY | noFollow | directory));
    }
    await recheck();
    return Object.freeze({ recheck, close });
  } catch (error) {
    await close();
    throw error;
  }
}
