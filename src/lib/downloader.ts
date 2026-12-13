/**
 * Downloader module - Streaming download with progress
 */

import { createWriteStream, existsSync, statSync } from 'fs';
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createCrc32c } from './crc32c.js';
import { getChromiumPlatformPrefix } from './platform-check.js';
import { fetchHttp } from './http-transport.js';
import {
  decodeSnapshotArchive,
  isIdentityEncoding,
  positiveDecimalSize,
  type SnapshotArchive,
} from './snapshot-archive-metadata.js';

const SNAPSHOT_METADATA_TIMEOUT_SECONDS = 30;
const SNAPSHOT_TRANSFER_TIMEOUT_MINUTES = 30;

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
  // Take the expected values before any asynchronous transport work.
  const selected = { ...archive };
  // Strong digests come from reviewed local pins, not mutable listings.
  if (selected.sha256 !== undefined && !hasConsistentStrongPin(selected)) {
    throw new Error('Invalid generation-pinned Chromium snapshot archive SHA-256.');
  }
  const signal = AbortSignal.timeout(SNAPSHOT_TRANSFER_TIMEOUT_MINUTES * 60_000);
  try {
    await transferWithProgress(selected.mediaLink, outputPath, onProgress, selected, signal);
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

function hasConsistentStrongPin(archive: SnapshotArchive): boolean {
  if (typeof archive.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(archive.sha256) ||
    typeof archive.generation !== 'string' || !/^[1-9][0-9]{9,19}$/.test(archive.generation)) {
    return false;
  }
  try {
    const values = new URL(archive.mediaLink).searchParams.getAll('generation');
    return values.length === 1 && values[0] === archive.generation;
  } catch {
    return false;
  }
}

function snapshotResponseError(response: Response, archive: SnapshotArchive): Error | undefined {
  if (response.status !== 200 || response.headers.has('content-range')) {
    return new Error('Chromium snapshot archive response must be HTTP 200 without Content-Range.');
  }
  if (archive.generation !== undefined && response.headers.get('x-goog-generation') !== archive.generation) {
    return new Error('Chromium snapshot archive generation did not match the pin.');
  }
  const encoding = response.headers.get('content-encoding');
  if (encoding !== null && !isIdentityEncoding(encoding)) {
    return new Error('Chromium snapshot archive response must use identity content encoding.');
  }
  const length = response.headers.get('content-length');
  if (length !== null && positiveDecimalSize(length) !== archive.size) {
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
    ? await fetchHttp(url, {
        headers: { 'accept-encoding': 'identity' }, signal,
        rejectRedirects: archive.generation !== undefined,
      })
    : await fetchHttp(url);
  if (archive) {
    const responseError = snapshotResponseError(response, archive);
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
  const expectedSha256 = archive?.sha256;
  const digest = expectedSha256 === undefined ? undefined : createHash('sha256');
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
        digest?.update(chunk);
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
      } else if (digest && digest.digest('hex') !== expectedSha256) {
        callback(new Error('Chromium snapshot archive SHA-256 did not match the pin.'));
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
