import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

interface InventoryEntry {
  readonly size: number;
  readonly sha256: string;
}

const maxFiles = 53;
const maxBytes = 323_228_943;
const safeName = /^[A-Za-z0-9._+-]{1,255}$/;

function refuse(): never {
  throw new Error('The installed Firefox files do not match the reviewed archive.');
}

function owned(st: Stats, uid: number): boolean {
  return st.uid === uid && (st.mode & 0o7022) === 0;
}

function sameObject(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.ctimeMs === b.ctimeMs && a.mode === b.mode;
}

// Linux provides descriptor-relative paths here. No unverified child directory
// becomes a pathname prefix, and no special file is read as a regular file.
function fdPath(handle: FileHandle): string {
  return '/proc/self/fd/' + handle.fd;
}

async function verifyFile(path: string, entry: InventoryEntry, uid: number): Promise<void> {
  const first = await lstat(path);
  if (!first.isFile() || !owned(first, uid) || first.nlink !== 1 || first.size !== entry.size) refuse();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!sameObject(first, before) || !before.isFile() || before.size !== entry.size) refuse();
    const hash = createHash('sha256');
    let count = 0;
    for await (const part of file.createReadStream({ start: 0, end: entry.size, autoClose: false })) {
      const bytes = part as Buffer;
      count += bytes.length;
      if (count > entry.size) refuse();
      hash.update(bytes);
    }
    const after = await file.stat();
    if (count !== entry.size || hash.digest('hex') !== entry.sha256 ||
        !sameObject(before, after) || !sameObject(after, await lstat(path))) refuse();
  } finally {
    await file.close();
  }
}

// Internal verifier only. Source identity is provided by the caller from the
// reviewed inventory, never from the install. The final path-based exec is not
// protected against a competing process with the same user's permissions.
export async function verifyFirefoxLaunchTree(
  root: string, inventory: Readonly<Record<string, InventoryEntry>>,
): Promise<void> {
  const uid = process.getuid?.();
  if (process.platform !== 'linux' || process.arch !== 'x64' || uid === undefined || uid === 0) refuse();
  const owner = uid;
  const files = new Map(Object.entries(inventory));
  if (files.size === 0 || files.size > maxFiles) refuse();
  const directories = new Set<string>();
  let total = 0;
  for (const [path, entry] of files) {
    const parts = path.split('/');
    if (parts.length < 2 || parts.length > 8 || parts[0] !== 'firefox' ||
        parts.some(p => !safeName.test(p) || p === '.' || p === '..') ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 || !/^[a-f0-9]{64}$/.test(entry.sha256)) refuse();
    total += entry.size;
    if (total > maxBytes) refuse();
    for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
      if (files.has(parent)) refuse();
      directories.add(parent);
    }
  }

  async function visit(path: string, name: string): Promise<void> {
    const dir = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const before = await dir.stat();
      if (!before.isDirectory() || !owned(before, owner)) refuse();
      const entries = await opendir(fdPath(dir));
      for await (const entry of entries) {
        const rel = name + '/' + entry.name;
        const child = join(fdPath(dir), entry.name);
        if (directories.delete(rel)) await visit(child, rel);
        else {
          const expected = files.get(rel);
          if (expected === undefined) refuse();
          await verifyFile(child, expected, owner);
          files.delete(rel);
        }
      }
      if (!sameObject(before, await dir.stat()) || !sameObject(before, await lstat(path))) refuse();
    } finally {
      await dir.close();
    }
  }

  try {
    if (!isAbsolute(root) || await realpath(root) !== root || !directories.delete('firefox')) refuse();
    await visit(root, 'firefox');
    if (files.size !== 0 || directories.size !== 0) refuse();
  } catch {
    refuse();
  }
}
