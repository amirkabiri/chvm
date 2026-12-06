/**
 * Downloader module - Streaming download with progress
 */

import { createWriteStream, existsSync, statSync } from 'fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getChromiumPlatformPrefix } from './platform-check.js';
import { fetchHttp } from './http-transport.js';

const browserArchiveByPlatform = {
  Mac_Arm: 'chrome-mac.zip',
  Win_x64: 'chrome-win.zip',
} as const;
type SnapshotPlatform = keyof typeof browserArchiveByPlatform;

export interface SnapshotArchive {
  name: string;
  mediaLink: string;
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
  return { name, mediaLink: validateMediaLink(selected.mediaLink, name) };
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
    'items(kind,mediaLink,metadata,name,size,updated),kind,prefixes,nextPageToken'
  );

  const response = await fetchHttp(url.toString());

  if (!response.ok) {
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
  return decodeSnapshotArchive(payload, platformPrefix, revision);
}

export async function downloadWithProgress(
  url: string,
  outputPath: string,
  onProgress?: (progress: DownloadProgress) => void
): Promise<void> {
  const response = await fetchHttp(url);

  if (!response.ok) {
    throw new Error(`Failed to download: HTTP ${response.status}`);
  }

  const body = response.body;
  if (!body) {
    throw new Error('Response body is null');
  }

  const totalSize = parseInt(response.headers.get('content-length') || '0', 10);
  let downloadedSize = 0;
  const progressStream = new Transform({
    transform(chunk: Uint8Array, _encoding, callback) {
      downloadedSize += chunk.length;
      try {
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
  });

  // The caller owns the staging directory and removes any failed output.
  // Connect all error handlers before reading, and let the sink pace the body.
  await pipeline(Readable.fromWeb(body), progressStream, createWriteStream(outputPath));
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
