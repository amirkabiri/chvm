import { closeSync, constants, openSync, readSync } from 'node:fs';
import { isAbsolute, normalize } from 'node:path';

// Start with filesystems whose Linux implementations use the POSIX ACL mask
// that matches group-class mode bits. Do not infer this from synthetic mode
// bits on a network share, FUSE, overlay, or an unknown filesystem.
const supported = new Set(['ext4', 'tmpfs']);
const tableLimit = 64 * 1024;
const octal = new Map([
  ['040', ' '],
  ['011', '\t'],
  ['012', '\n'],
  ['134', '\\'],
]);

function within(path: string, parent: string): boolean {
  return parent === '/' || path === parent || path.startsWith(parent + '/');
}

/** Check the namespace's mounts before touching the supplied path. */
export function linuxDiagnosticMountsAllow(table: string, diagnosticDir: string): boolean {
  if (!table.endsWith('\n') || table.includes('\uFFFD') || !isAbsolute(diagnosticDir)) return false;
  let root = false;
  for (const line of table.slice(0, -1).split('\n')) {
    const fields = line.split(' ');
    const separator = fields.indexOf('-', 6);
    if (separator < 6 || fields.length !== separator + 4) return false;
    const raw = fields[4];
    // mountinfo escapes whitespace and literal backslashes in path fields.
    if (/\\(?!040|011|012|134)/.test(raw)) return false;
    const mount = raw.replace(/\\([0-7]{3})/g, (_, key: string) => octal.get(key) ?? '');
    if (!isAbsolute(mount) || normalize(mount) !== mount) return false;
    if (mount === '/') root = true;
    if (within(mount, diagnosticDir)) return false; // no mounts on the store or individual slots
    if (within(diagnosticDir, mount) && !supported.has(fields[separator + 1])) return false;
  }
  return root;
}

export function localLinuxDiagnosticPath(diagnosticDir: string): boolean {
  if (process.platform !== 'linux') return false;
  // procfs generates each record on read; a short read is not necessarily EOF.
  // Limit total bytes and fail closed for absent or oversized mount tables.
  try {
    const buffer = Buffer.alloc(tableLimit + 1);
    const fd = openSync('/proc/self/mountinfo', constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      let count = 0;
      while (count < buffer.length) {
        const size = readSync(fd, buffer, count, buffer.length - count, null);
        if (size === 0) break;
        count += size;
      }
      return count <= tableLimit && linuxDiagnosticMountsAllow(buffer.toString('utf8', 0, count), diagnosticDir);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}
