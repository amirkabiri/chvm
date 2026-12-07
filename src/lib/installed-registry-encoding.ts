import { constants } from 'node:fs';
import fs from 'node:fs/promises';

// This is a limit on persisted UTF-8 bytes, not the number of installations.
export const MAX_CHROMIUM_REGISTRY_BYTES = 8 * 1024 * 1024;

export class ChromiumRegistryTooLarge extends Error {
  constructor() {
    super('The installed Chromium registry (installed.json) exceeds 8 MiB. Keep a backup before recovering it.');
    this.name = 'ChromiumRegistryTooLarge';
  }
}

export function encodeInstalledRegistry(registry: Record<string, unknown>): string {
  const formatted = JSON.stringify(registry, null, 2);
  if (Buffer.byteLength(formatted, 'utf8') <= MAX_CHROMIUM_REGISTRY_BYTES) return formatted;

  // A compact legacy file can fit even when rewriting it prettily would not.
  // No records or unknown properties are dropped to make it fit.
  const compact = JSON.stringify(registry);
  if (Buffer.byteLength(compact, 'utf8') <= MAX_CHROMIUM_REGISTRY_BYTES) return compact;

  throw new ChromiumRegistryTooLarge();
}

export async function readInstalledRegistryBytes(path: string): Promise<string> {
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
  const file = await fs.open(path, flags);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Expected installed.json to be a regular file.');
    if (info.size > MAX_CHROMIUM_REGISTRY_BYTES) throw new ChromiumRegistryTooLarge();
    const chunks: Buffer[] = [];
    let bytes = 0;
    for (;;) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_CHROMIUM_REGISTRY_BYTES + 1 - bytes));
      const { bytesRead } = await file.read(chunk, 0, chunk.length);
      if (bytesRead === 0) return Buffer.concat(chunks, bytes).toString('utf8');
      bytes += bytesRead;
      if (bytes > MAX_CHROMIUM_REGISTRY_BYTES) throw new ChromiumRegistryTooLarge();
      chunks.push(chunk.subarray(0, bytesRead));
    }
  } finally {
    await file.close();
  }
}
