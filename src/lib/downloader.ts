/**
 * Downloader module - Streaming download with progress
 */

import { createWriteStream, existsSync, statSync } from 'fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createCrc32c } from './crc32c.js';
import { getChromiumPlatformPrefix } from './platform-check.js';
import { fetchHttp } from './http-transport.js';

const browserArchiveByPlatform = {
  Mac_Arm: 'chrome-mac.zip',
  Win_x64: 'chrome-win.zip',
} as const;
type SnapshotPlatform = keyof typeof browserArchiveByPlatform;
const SNAPSHOT_METADATA_TIMEOUT_SECONDS = 30;
const SNAPSHOT_TRANSFER_TIMEOUT_MINUTES = 30;

export interface SnapshotArchive {
  name: string;
  mediaLink: string;
  size: number;
  crc32c?: string;
}

const mediaOrigins = new Set([
  'https://www.googleapis.com',
  'https://storage.googleapis.com',
  'https://content-storage.googleapis.com',
]);
const mediaPaths = [
  '/download/storage/v1/b/chromium-browser-snapshots/o/',
  '/storage/v1/b/chromium-browser-snapshots/o/',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateMediaLink(value: unknown, objectName: string): string {
  if (typeof value === 'string' && !/[\s\\#]/.test(value)) {
    try {
      const url = new URL(value);
      const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
      const base = mediaPaths.find(path => url.pathname.startsWith(path));
      const encodedObject = base && url.pathname.slice(base.length);
      const format = url.searchParams.getAll('alt');
      const generation = url.searchParams.getAll('generation');
      if (mediaOrigins.has(url.origin) && authority && !authority.includes('@') &&
          !url.username && !url.password && !url.port &&
          encodedObject && !encodedObject.includes('/') && decodeURIComponent(encodedObject) === objectName &&
          format.length === 1 && format[0] === 'media' &&
          (generation.length === 0 || (generation.length === 1 && /^[1-9]\d*$/.test(generation[0])))) {
        return value;
      }
    } catch {
      // Don't echo an untrusted URL, query, or parser error.
    }
  }
  throw new Error('Invalid Chromium snapshot archive download URL.');
}

function positiveDecimalSize(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return;
  const size = Number(value);
  return Number.isSafeInteger(size) && String(size) === value ? size : undefined;
}

function isIdentityEncoding(value: unknown): boolean {
  return typeof value === 'string' && value.toLowerCase() === 'identity';
}

function readSnapshotChecksum(item: Record<string, unknown>): string | undefined {
  if (!Object.hasOwn(item, 'crc32c')) return;
  const value = item.crc32c;
  if (typeof value === 'string' && /^[A-Za-z0-9+/]{6}==$/.test(value)) {
    const checksum = Buffer.from(value, 'base64');
    if (checksum.length === 4 && checksum.toString('base64') === value) return value;
  }
  throw new Error('Invalid Chromium snapshot archive metadata CRC32C.');
}

export function decodeSnapshotArchive(
  payload: unknown,
  platform: SnapshotPlatform,
  revision: string
): SnapshotArchive {
  if (!isRecord(payload) || (payload.items !== undefined && !Array.isArray(payload.items))) {
    throw new Error('Invalid Chromium snapshot metadata listing.');
  }
  const items: unknown[] = payload.items ?? [];
  if (items.length === 0) {
    throw new Error(`No files found for revision ${revision}`);
  }

  const name = `${platform}/${revision}/${browserArchiveByPlatform[platform]}`;
  let selected: Record<string, unknown> | undefined;
  for (const item of items) {
    if (!isRecord(item) || typeof item.name !== 'string') {
      throw new Error('Invalid Chromium snapshot metadata listing.');
    }
    if (item.name !== name) continue;
    if (selected) {
      throw new Error(`Multiple exact Chromium snapshot archives found for revision ${revision}.`);
    }
    selected = item;
  }
  if (!selected) {
    throw new Error(`No exact Chromium snapshot archive found for revision ${revision}.`);
  }
  const mediaLink = validateMediaLink(selected.mediaLink, name);
  const size = positiveDecimalSize(selected.size);
  if (size === undefined) {
    throw new Error('Invalid Chromium snapshot archive metadata size.');
  }
  if (Object.hasOwn(selected, 'contentEncoding') && !isIdentityEncoding(selected.contentEncoding)) {
    throw new Error('Invalid Chromium snapshot archive metadata content encoding.');
  }
  const crc32c = readSnapshotChecksum(selected);
  return crc32c === undefined ? { name, mediaLink, size } : { name, mediaLink, size, crc32c };
}

export interface DownloadProgress {
  downloaded: number;
  total: number;
  percentage: number;
}

export interface RetryOptions {
  retries?: number;
  delay?: number;
  backoff?: number;
}

export interface ValidationOptions {
  expectedSize?: number;
}

export interface ValidationResult {
  valid: boolean;
  size: number;
}

export async function fetchRevisionArchive(
  revision: string
): Promise<SnapshotArchive> {
  const platformPrefix = getChromiumPlatformPrefix();
  if (platformPrefix !== 'Mac_Arm' && platformPrefix !== 'Win_x64') {
    throw new Error('Unsupported Chromium snapshot platform.');
  }
  // Use URL object for proper encoding
  const url = new URL(
    'https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o'
  );
  url.searchParams.set('delimiter', '/');
  url.searchParams.set('prefix', `${platformPrefix}/${revision}/`);
  url.searchParams.set(
    'fields',
    'items(kind,mediaLink,metadata,name,size,crc32c,contentEncoding,updated),kind,prefixes,nextPageToken'
  );

  // Install holds its lock during this lookup. Bound headers and body
  // together without imposing the same limit on the larger archive transfer.
  const signal = AbortSignal.timeout(SNAPSHOT_METADATA_TIMEOUT_SECONDS * 1000);
  try {
    const response = await fetchHttp(url.toString(), { signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(
        `Failed to fetch metadata for revision ${revision}: HTTP ${response.status}`
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error('Invalid Chromium snapshot metadata JSON.');
    }
    signal.throwIfAborted();
    return decodeSnapshotArchive(payload, platformPrefix, revision);
  } catch (error) {
    if (signal.aborted) {
      throw new Error(
        `Chromium snapshot metadata request timed out after ${SNAPSHOT_METADATA_TIMEOUT_SECONDS} seconds.`
      );
    }
    throw error;
  }
}

export async function downloadWithProgress(
  url: string,
  outputPath: string,
  onProgress?: (progress: DownloadProgress) => void
): Promise<void> {
  await transferWithProgress(url, outputPath, onProgress);
}

export async function downloadSnapshotArchive(
  archive: SnapshotArchive,
  outputPath: string,
  onProgress?: (progress: DownloadProgress) => void
): Promise<void> {
  const signal = AbortSignal.timeout(SNAPSHOT_TRANSFER_TIMEOUT_MINUTES * 60_000);
  try {
    await transferWithProgress(archive.mediaLink, outputPath, onProgress, archive, signal);
    signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted) {
      throw new Error(
        `Chromium snapshot archive download timed out after ${SNAPSHOT_TRANSFER_TIMEOUT_MINUTES} minutes.`
      );
    }
    throw error;
  }
}

function snapshotResponseError(response: Response, size: number): Error | undefined {
  if (response.status !== 200 || response.headers.has('content-range')) {
    return new Error('Chromium snapshot archive response must be HTTP 200 without Content-Range.');
  }
  const encoding = response.headers.get('content-encoding');
  if (encoding !== null && !isIdentityEncoding(encoding)) {
    return new Error('Chromium snapshot archive response must use identity content encoding.');
  }
  const length = response.headers.get('content-length');
  if (length !== null && positiveDecimalSize(length) !== size) {
    return new Error('Chromium snapshot archive Content-Length did not match metadata.');
  }
  return;
}

async function transferWithProgress(
  url: string,
  outputPath: string,
  onProgress?: (progress: DownloadProgress) => void,
  archive?: SnapshotArchive,
  signal?: AbortSignal
): Promise<void> {
  const response = archive
    ? await fetchHttp(url, { headers: { 'accept-encoding': 'identity' }, signal })
    : await fetchHttp(url);
  if (archive) {
    const responseError = snapshotResponseError(response, archive.size);
    if (responseError) {
      await response.body?.cancel().catch(() => {});
      throw responseError;
    }
  } else if (!response.ok) {
    throw new Error(`Failed to download: HTTP ${response.status}`);
  }

  const body = response.body;
  if (!body) {
    throw new Error('Response body is null');
  }

  const totalSize = archive?.size ?? parseInt(response.headers.get('content-length') || '0', 10);
  const checksum = archive?.crc32c === undefined ? undefined : createCrc32c();
  let downloadedSize = 0;
  const progressStream = new Transform({
    transform(chunk: Uint8Array, _encoding, callback) {
      // The chunk must fit before it can be forwarded to disk.
      if (archive && chunk.byteLength > archive.size - downloadedSize) {
        callback(new Error('Chromium snapshot archive length did not match metadata.'));
        return;
      }
      downloadedSize += chunk.byteLength;
      try {
        checksum?.update(chunk);
        if (onProgress && totalSize > 0) {
          onProgress({
            downloaded: downloadedSize,
            total: totalSize,
            percentage: Math.round((downloadedSize / totalSize) * 100),
          });
        }
      } catch (error) {
        callback(error instanceof Error ? error : new Error('Download progress callback failed.', { cause: error }));
        return;
      }
      callback(null, chunk);
    },
    flush(callback) {
      if (archive && downloadedSize !== archive.size) {
        callback(new Error('Chromium snapshot archive length did not match metadata.'));
      } else if (checksum && checksum.digestBase64() !== archive?.crc32c) {
        callback(new Error('Chromium snapshot archive CRC32C did not match metadata.'));
      } else {
        callback();
      }
    },
  });

  // The caller owns the staging directory and removes any failed output.
  // Connect all error handlers before reading, and let the sink pace the body.
  await pipeline(Readable.fromWeb(body), progressStream, createWriteStream(outputPath), { signal });
}

export async function retryFetch<T>(
  fetchFn: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const { retries = 3, delay = 1000, backoff = 2 } = options;

  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetchFn();
    } catch (error) {
      lastError = error as Error;

      if (attempt < retries) {
        const waitTime = delay * Math.pow(backoff, attempt);
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }
    }
  }

  throw lastError;
}

export async function streamDownload(
  url: string
): Promise<ReadableStream<Uint8Array> | null> {
  const response = await fetchHttp(url);

  if (!response.ok) {
    throw new Error(`Failed to download: HTTP ${response.status}`);
  }

  return response.body;
}

export async function validateDownload(
  filePath: string,
  options: ValidationOptions = {}
): Promise<ValidationResult> {
  const { expectedSize } = options;

  if (!existsSync(filePath)) {
    throw new Error('Downloaded file does not exist');
  }

  const stats = statSync(filePath);

  if (expectedSize && stats.size !== expectedSize) {
    throw new Error(
      `File size mismatch: expected ${expectedSize}, got ${stats.size}`
    );
  }

  return {
    valid: true,
    size: stats.size,
  };
}
