import fs from 'fs/promises';

// The download limit is 4 MiB. Allow room for JSON formatting on disk,
// while ensuring that writers never promote a file readers will reject.
export const MAX_CACHED_CHROMIUM_CATALOG_BYTES = 8 * 1024 * 1024;

export class CachedChromiumCatalogTooLarge extends Error {
  constructor() {
    super('Cached Chromium catalog exceeds 8 MiB.');
  }
}

export async function readCachedChromiumCatalog(path: string, maxAgeMs?: number): Promise<string | undefined> {
  const file = await fs.open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Expected a regular Chromium catalog file.');
    if (maxAgeMs !== undefined) {
      const age = Date.now() - info.mtimeMs;
      if (age < 0 || age >= maxAgeMs) return;
    }
    if (info.size > MAX_CACHED_CHROMIUM_CATALOG_BYTES) throw new CachedChromiumCatalogTooLarge();
    const chunks: Buffer[] = [];
    let bytes = 0;
    for (;;) {
      // Bound reads even if the file grows after stat. The extra byte
      // distinguishes exact-limit input from a truncated larger document.
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_CACHED_CHROMIUM_CATALOG_BYTES + 1 - bytes));
      const { bytesRead } = await file.read(chunk, 0, chunk.length);
      if (bytesRead === 0) return Buffer.concat(chunks, bytes).toString('utf8');
      bytes += bytesRead;
      if (bytes > MAX_CACHED_CHROMIUM_CATALOG_BYTES) throw new CachedChromiumCatalogTooLarge();
      chunks.push(chunk.subarray(0, bytesRead));
    }
  } finally {
    await file.close();
  }
}
