import { closeSync, constants, openSync, readSync } from 'node:fs';
import { posix } from 'node:path';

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
function allowedMounts(table: string, diagnosticDir: string): Set<number> | undefined {
  if (!table.endsWith('\n') || table.includes('\uFFFD') || !posix.isAbsolute(diagnosticDir)) return undefined;
  let root = false;
  const local = new Set<number>();
  for (const line of table.slice(0, -1).split('\n')) {
    const fields = line.split(' ');
    const separator = fields.indexOf('-', 6);
    if (separator < 6 || fields.length !== separator + 4) return undefined;
    const idField = fields[0];
    const raw = fields[4];
    const filesystem = fields[separator + 1];
    if (idField === undefined || raw === undefined || filesystem === undefined) return undefined;
    // mountinfo escapes whitespace and literal backslashes in path fields.
    if (/\\(?!040|011|012|134)/.test(raw)) return undefined;
    const mount = raw.replace(/\\([0-7]{3})/g, (_, key: string) => octal.get(key) ?? '');
    if (!posix.isAbsolute(mount) || posix.normalize(mount) !== mount) return undefined;
    if (mount === '/') root = true;
    const id = Number(idField);
    if (!/^[1-9]\d*$/.test(idField) || !Number.isSafeInteger(id)) return undefined;
    if (supported.has(filesystem)) local.add(id);
    if (within(mount, diagnosticDir)) return undefined; // no mounts on the store or individual slots
    if (within(diagnosticDir, mount) && !supported.has(filesystem)) return undefined;
  }
  return root ? local : undefined;
}


export function linuxDiagnosticMountsAllow(table: string, diagnosticDir: string): boolean {
  return allowedMounts(table, diagnosticDir) !== undefined;
}

function readBoundedProc(path: string, limit: number): string | undefined {
  const buffer = Buffer.alloc(limit + 1);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    let count = 0;
    while (count < buffer.length) {
      const size = readSync(fd, buffer, count, buffer.length - count, null);
      if (size === 0) break;
      count += size;
    }
    return count <= limit ? buffer.toString('utf8', 0, count) : undefined;
  } finally {
    closeSync(fd);
  }
}

export function approvedLinuxDiagnosticMounts(diagnosticDir: string): ReadonlySet<number> | undefined {
  if (process.platform !== 'linux') return;
  // procfs generates each record on read; a short read is not necessarily EOF.
  try {
    const table = readBoundedProc('/proc/self/mountinfo', tableLimit);
    return table === undefined ? undefined : allowedMounts(table, diagnosticDir);
  } catch {
    return;
  }
}

export function localLinuxDiagnosticPath(diagnosticDir: string): boolean {
  return approvedLinuxDiagnosticMounts(diagnosticDir) !== undefined;
}

/** Verify the opened object, not just its spelled path (ext4 can case-fold). */
export function linuxOpenMountId(fd: number): number | undefined {
  try {
    const status = readBoundedProc('/proc/self/fdinfo/' + fd, 4096);
    const id = /^mnt_id:\s*([1-9]\d*)$/m.exec(status ?? '')?.[1];
    const parsed = Number(id);
    return id !== undefined && Number.isSafeInteger(parsed) ? parsed : undefined;
  } catch {
    return;
  }
}
