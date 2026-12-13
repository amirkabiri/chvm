import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync,
  renameSync, unlinkSync, writeFileSync, type Stats,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { approvedLinuxDiagnosticMounts, linuxOpenMountId } from './command-diagnostics-mounts.js';

const commandNames = ['update', 'open', 'install', 'uninstall', 'upgrade'] as const;
const outcomeNames = ['ok', 'launch-dispatched', 'command-failed', 'interrupted'] as const;
const commands: ReadonlySet<string> = new Set(commandNames);
const outcomes: ReadonlySet<string> = new Set(outcomeNames);
const slotCount = 16;
const recordLimitBytes = 256;
const ageLimitMs = 24 * 60 * 60 * 1000;
const maxElapsedMs = 300_000;

export interface CommandDiagnostic {
  readonly v: 1;
  readonly command: (typeof commandNames)[number];
  readonly outcome: (typeof outcomeNames)[number];
  readonly elapsedMs: number;
}

export function isDiagnosticCommand(command: string): command is CommandDiagnostic['command'] {
  return commands.has(command);
}

export function commandDiagnostic(
  command: string,
  durationMs: number,
  exitCode: number,
): CommandDiagnostic | undefined {
  if (!isDiagnosticCommand(command) || !Number.isFinite(durationMs)) return;
  const outcome = exitCode === 0 ? (command === 'open' ? 'launch-dispatched' : 'ok') :
    exitCode === 130 || exitCode === 143 ? 'interrupted' : 'command-failed';
  return {
    v: 1,
    command,
    outcome,
    elapsedMs: Math.round(Math.max(0, Math.min(durationMs, maxElapsedMs)) / 100) * 100,
  };
}

function validRecord(input: unknown): input is CommandDiagnostic {
  if (typeof input !== 'object' || !input || Array.isArray(input)) return false;
  const row = input as Record<string, unknown>;
  return Object.keys(row).length === 4 && row.v === 1 &&
    typeof row.command === 'string' && isDiagnosticCommand(row.command) &&
    typeof row.outcome === 'string' && outcomes.has(row.outcome) &&
    (row.outcome !== 'launch-dispatched' || row.command === 'open') &&
    (row.outcome !== 'ok' || row.command !== 'open') &&
    typeof row.elapsedMs === 'number' && Number.isInteger(row.elapsedMs) &&
    row.elapsedMs >= 0 && row.elapsedMs <= maxElapsedMs && row.elapsedMs % 100 === 0;
}

function state(path: string): Stats | undefined {
  return lstatSync(path, { throwIfNoEntry: false });
}

/**
 * On supported local Linux mounts, refuse symlink and shared ancestors, except
 * sticky root-owned temporary roots. This does not protect against privileged
 * mount changes, root, or another process running as the same UID.
 */
function directoryMountId(path: string): number | undefined {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY |
    constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    return linuxOpenMountId(fd);
  } finally {
    closeSync(fd);
  }
}

function privateDirectory(home: string, create: boolean): { path: string; mount: number } | undefined {
  if (process.platform !== 'linux' || !process.getuid || !process.geteuid ||
      !constants.O_NOFOLLOW || !constants.O_NONBLOCK) return;
  const uid = process.getuid();
  if (uid !== process.geteuid()) return;
  const absolute = resolve(home);
  const path = join(absolute, 'command-diagnostics');
  const permitted = approvedLinuxDiagnosticMounts(path);
  if (!permitted) return;
  const lineage = [absolute];
  for (let cursor = absolute; dirname(cursor) !== cursor;) {
    cursor = dirname(cursor);
    lineage.push(cursor);
  }
  // Inspect from the root down so a descendant is not resolved through an
  // unchecked directory. On Linux, lstat never treats a symlink as a directory.
  let mount: number | undefined;
  for (const cursor of lineage.reverse()) {
    const stat = state(cursor);
    if (!stat?.isDirectory() || (stat.uid !== uid && stat.uid !== 0)) return;
    if ((stat.mode & 0o022) && (stat.uid !== 0 || !(stat.mode & 0o1000))) return;
    if (cursor === absolute && stat.uid !== uid) return;
    mount = directoryMountId(cursor);
    if (mount === undefined || !permitted.has(mount)) return;
  }

  if (create && !state(path)) {
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      // Another chvm may have created it. Verify the resulting directory below.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const stat = state(path);
  if (stat?.isDirectory() && stat.uid === uid && !(stat.mode & 0o077) &&
      mount !== undefined && directoryMountId(path) === mount) return { path, mount };
  return;
}

function safeRegular(stat: Stats | undefined): stat is Stats {
  return Boolean(stat?.isFile() && stat.uid === process.getuid?.() &&
    stat.nlink === 1 && !(stat.mode & 0o077) && stat.size <= recordLimitBytes);
}

function sameFile(a: Stats | undefined, b: Stats | undefined): boolean {
  return a === undefined || b === undefined ? a === b :
    a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs;
}

function recent(stat: Stats, now: number): boolean {
  // stat exposes fractional mtime milliseconds; Date.now() is rounded down.
  // A file completed during this millisecond is not a future record.
  const modified = Math.floor(stat.mtimeMs);
  return modified <= now && now - modified < ageLimitMs;
}

function slots(path: string) {
  return Array.from({ length: slotCount }, (_, index) => {
    const filename = join(path, 'slot-' + index + '.json');
    return { filename, before: state(filename) };
  });
}

function openedLocalRecord(fd: number, before: Stats, mount: number): boolean {
  const info = fstatSync(fd);
  return linuxOpenMountId(fd) === mount && safeRegular(info) && sameFile(before, info);
}

// Each pending file is an exclusive lock for one slot. Readers see either the
// old complete record or the new one. Contention falls through to another
// slot, without sleeps, blocking lock acquisition, or unbounded file creation.
function replaceSlot(filename: string, before: Stats | undefined, mount: number, body?: string): boolean {
  const pending = filename + '.pending';
  let handle: number | undefined;
  let renamed = false;
  try {
    handle = openSync(pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    if (linuxOpenMountId(handle) !== mount) return false;
    const current = state(filename);
    if (!sameFile(before, current) || (current && !safeRegular(current))) return false;
    if (current) {
      const currentHandle = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!openedLocalRecord(currentHandle, current, mount)) return false;
      } finally {
        closeSync(currentHandle);
      }
    }
    if (body === undefined) {
      if (current) unlinkSync(filename);
      return true;
    }
    writeFileSync(handle, body, 'utf8');
    if (!sameFile(fstatSync(handle), state(pending))) return false;
    renameSync(pending, filename);
    renamed = true;
    return true;
  } catch {
    return false;
  } finally {
    if (handle !== undefined) {
      try {
        if (!renamed && sameFile(fstatSync(handle), state(pending))) unlinkSync(pending);
      } catch {
        // Never obstruct the real CLI exit path.
      }
      try { closeSync(handle); } catch { /* diagnostic storage is optional */ }
    }
  }
}

export function recordCommandDiagnostic(home: string, row: CommandDiagnostic): void {
  if (!validRecord(row)) return;
  try {
    const directory = privateDirectory(home, true);
    if (!directory) return;
    const now = Date.now();
    for (const { filename, before } of slots(directory.path)) {
      // A concurrent writer can create a newer file after our clock snapshot.
      // Only expire genuinely old files; do not confuse newer with expired.
      if (safeRegular(before) && now - Math.floor(before.mtimeMs) >= ageLimitMs) replaceSlot(filename, before, directory.mount);
    }
    const available = slots(directory.path).filter(({ before }) => !before || safeRegular(before));
    available.sort((a, b) => (a.before?.mtimeMs ?? 0) - (b.before?.mtimeMs ?? 0));
    // Build the serialized allowlist ourselves; don't accept hidden fields or a
    // custom toJSON method supplied by another command.
    const { v, command, outcome, elapsedMs } = row;
    const body = JSON.stringify({ v, command, outcome, elapsedMs }) + '\n';
    if (Buffer.byteLength(body, 'utf8') > recordLimitBytes) return;
    for (const { filename, before } of available) {
      if (replaceSlot(filename, before, directory.mount, body)) return;
    }
  } catch {
    // Missing, insecure, full or failed diagnostics must never change the CLI.
  }
}

export function readRecentCommandDiagnostics(home: string): CommandDiagnostic[] {
  try {
    const directory = privateDirectory(home, false);
    if (!directory) return [];
    const now = Date.now();
    const rows: CommandDiagnostic[] = [];
    const available = slots(directory.path).sort((a, b) =>
      (b.before?.mtimeMs ?? 0) - (a.before?.mtimeMs ?? 0));
    for (const { filename, before } of available) {
      if (!safeRegular(before) || !recent(before, now)) continue;
      let handle: number | undefined;
      try {
        handle = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        if (!openedLocalRecord(handle, before, directory.mount)) continue;
        const buffer = Buffer.alloc(recordLimitBytes + 1);
        const count = readSync(handle, buffer, 0, buffer.length, 0);
        if (count !== before.size || count > recordLimitBytes) continue;
        const record: unknown = JSON.parse(buffer.subarray(0, count).toString('utf8'));
        if (validRecord(record)) rows.push(record);
      } catch {
        // Ignore invalid or changing bytes; never copy them to feedback.
      } finally {
        if (handle !== undefined) {
          try { closeSync(handle); } catch { /* optional diagnostics */ }
        }
      }
    }
    return rows;
  } catch {
    return [];
  }
}

export function diagnosticExcerpt(
  rows: readonly CommandDiagnostic[],
  byteLimit: number,
): { text: string; hasLaunchDispatch: boolean } {
  const heading = 'Recent chvm command diagnostics (newest first):';
  const lines: string[] = [];
  let bytes = Buffer.byteLength(heading);
  let hasLaunchDispatch = false;
  for (const row of rows.slice(0, slotCount)) {
    if (!validRecord(row)) continue;
    const elapsed = row.elapsedMs === maxElapsedMs ? 'about 5 min or longer' : `${row.elapsedMs} ms`;
    const line = `- ${row.command} | ${row.outcome} | ${elapsed}`;
    const cost = Buffer.byteLength(line) + 1;
    if (bytes + cost > byteLimit) break;
    bytes += cost;
    lines.push(line);
    if (row.command === 'open' && row.outcome === 'launch-dispatched') hasLaunchDispatch = true;
  }
  return { text: lines.length > 0 ? [heading, ...lines].join('\n') : '', hasLaunchDispatch };
}
