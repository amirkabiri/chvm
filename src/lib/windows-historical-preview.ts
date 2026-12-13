import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { assertHistoricalNativeHost } from './historical-host.js';
import { isWindows } from './platform-check.js';
import type { CachedChromiumVersion } from './storage.js';
import type { HostPreviewEntry } from './apple-silicon-host-catalog.js';

export const windowsHistoricalMarker = 'win-x64-587811' as const;
export const windowsHistoricalVersion = '70.0.3538.0';
export const windowsHistoricalRevision = '587811';
const executableSha256 = '1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674';
const maxExecutableBytes = 128 * 1024 * 1024;

export const windowsHistoricalRow = Object.freeze<HostPreviewEntry>({
  version: windowsHistoricalVersion,
  chromium_main_branch_position: Number(windowsHistoricalRevision),
  channel: 'Preview',
});

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasWindowsHistoricalMarker(value: unknown): boolean {
  return record(value) && Object.hasOwn(value, 'windowsHistoricalPreview');
}

export function reservedWindowsHistoricalRevision(revision: string): boolean {
  // Upstream used the same commit position on Mac; don't reserve it there.
  return isWindows() && revision === windowsHistoricalRevision;
}

export async function windowsHistoricalPreviewEnabled(
  optIn = process.env.CHVM_WINDOWS_HISTORICAL_PREVIEW,
): Promise<boolean> {
  if (optIn !== '1' || !isWindows()) return false;
  try {
    await assertHistoricalNativeHost();
    return true;
  } catch {
    // The ordinary catalog and providers remain usable if WMI cannot verify this host.
    return false;
  }
}

export function withWindowsHistoricalPreview<T extends CachedChromiumVersion>(
  catalog: T[], enabled: boolean,
): (T | typeof windowsHistoricalRow)[] {
  if (!enabled || catalog.some(row => row.version === windowsHistoricalVersion ||
    row.chromium_main_branch_position === Number(windowsHistoricalRevision))) return catalog;
  // Keep the ordinary order and precedence intact. Do not let mutable catalog
  // text manufacture the identity of this locally constructed row.
  return [...catalog, windowsHistoricalRow];
}

export function assertWindowsHistoricalReceipt(
  label: string, installed: Record<string, unknown>,
): void {
  const receipt = installed[label];
  if (label !== windowsHistoricalVersion || !record(receipt) ||
      !Object.hasOwn(receipt, 'windowsHistoricalPreview') ||
      receipt.windowsHistoricalPreview !== windowsHistoricalMarker ||
      receipt.revision !== windowsHistoricalRevision) {
    throw new Error('The installed Windows Chromium 70 preview receipt is invalid.');
  }
  if (Object.entries(installed).some(([other, row]) => other !== label && record(row) &&
    (row.revision === windowsHistoricalRevision || hasWindowsHistoricalMarker(row)))) {
    throw new Error('Multiple installed records claim the Windows Chromium 70 preview.');
  }
}

export function assertWindowsHistoricalReceiptVacant(installed: Record<string, unknown>): void {
  if (Object.values(installed).some(row => record(row) &&
    (row.revision === windowsHistoricalRevision || hasWindowsHistoricalMarker(row)))) {
    throw new Error('A conflicting installed record already claims the Windows Chromium 70 preview.');
  }
}

export function refuseWindowsHistoricalLaunch(revision: string, receipt?: unknown): void {
  if (reservedWindowsHistoricalRevision(revision) || hasWindowsHistoricalMarker(receipt)) {
    throw new Error('chvm open does not launch the Windows Chromium 70 preview.');
  }
}

// The reviewed executable hash binds the exact Chromium product version as
// well as its bytes; separately read PE headers rather than trust a ZIP name.
export async function verifyWindowsHistoricalExecutable(path: string): Promise<void> {
  try {
    const direct = await lstat(path);
    if (!direct.isFile() || direct.nlink !== 1 ||
        relative(path, await realpath(path)) !== '') throw new Error('indirect path');

    const file = await open(path, 'r');
    try {
      const identity = await file.stat();
      if (!identity.isFile() || identity.dev !== direct.dev || identity.ino !== direct.ino ||
          identity.nlink !== 1 || identity.size < 64 || identity.size > maxExecutableBytes) {
        throw new Error('unexpected executable identity');
      }
      const header = Buffer.alloc(64);
      if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length ||
        header.readUInt16LE(0) !== 0x5a4d) throw new Error('invalid DOS header');
      const offset = header.readUInt32LE(0x3c);
      const signature = Buffer.alloc(6);
      if (offset < 64 || offset > identity.size - signature.length ||
          (await file.read(signature, 0, signature.length, offset)).bytesRead !== signature.length ||
          signature.readUInt32LE(0) !== 0x4550 || signature.readUInt16LE(4) !== 0x8664) {
        throw new Error('invalid AMD64 header');
      }

      const hash = createHash('sha256');
      let bytes = 0;
      for await (const chunk of file.createReadStream({ start: 0, autoClose: false })) {
        bytes += chunk.length;
        if (bytes > identity.size) throw new Error('executable grew');
        hash.update(chunk);
      }
      if (bytes !== identity.size || hash.digest('hex') !== executableSha256) {
        throw new Error('executable hash mismatch');
      }
    } finally {
      await file.close();
    }
  } catch {
    throw new Error('The Windows Chromium 70 preview executable did not match the reviewed AMD64 build.');
  }
}
