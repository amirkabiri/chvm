const browserArchiveByPlatform = {
  Mac_Arm: 'chrome-mac.zip',
  Win_x64: 'chrome-win.zip',
} as const;
type SnapshotPlatform = keyof typeof browserArchiveByPlatform;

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
      const [exactGeneration] = generation;
      if (
        mediaOrigins.has(url.origin) &&
        authority &&
        !authority.includes('@') &&
        !url.username &&
        !url.password &&
        !url.port &&
        encodedObject &&
        !encodedObject.includes('/') &&
        decodeURIComponent(encodedObject) === objectName &&
        format.length === 1 &&
        format[0] === 'media' &&
        (generation.length === 0 ||
          (generation.length === 1 &&
            exactGeneration !== undefined &&
            /^[1-9]\d*$/.test(exactGeneration)))
      ) {
        return value;
      }
    } catch {
      // Don't echo an untrusted URL, query, or parser error.
    }
  }
  throw new Error('Invalid Chromium snapshot archive download URL.');
}

export function positiveDecimalSize(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return;
  const size = Number(value);
  return Number.isSafeInteger(size) && String(size) === value
    ? size
    : undefined;
}

export function isIdentityEncoding(value: unknown): boolean {
  return typeof value === 'string' && value.toLowerCase() === 'identity';
}

function readSnapshotChecksum(
  item: Record<string, unknown>
): string | undefined {
  if (!Object.hasOwn(item, 'crc32c')) return;
  const value = item.crc32c;
  if (typeof value === 'string' && /^[A-Za-z0-9+/]{6}==$/.test(value)) {
    const checksum = Buffer.from(value, 'base64');
    if (checksum.length === 4 && checksum.toString('base64') === value)
      return value;
  }
  throw new Error('Invalid Chromium snapshot archive metadata CRC32C.');
}

export function decodeSnapshotArchive(
  payload: unknown,
  platform: SnapshotPlatform,
  revision: string
): SnapshotArchive {
  if (
    !isRecord(payload) ||
    (payload.items !== undefined && !Array.isArray(payload.items))
  ) {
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
      throw new Error(
        `Multiple exact Chromium snapshot archives found for revision ${revision}.`
      );
    }
    selected = item;
  }
  if (!selected) {
    throw new Error(
      `No exact Chromium snapshot archive found for revision ${revision}.`
    );
  }
  const mediaLink = validateMediaLink(selected.mediaLink, name);
  const size = positiveDecimalSize(selected.size);
  if (size === undefined) {
    throw new Error('Invalid Chromium snapshot archive metadata size.');
  }
  if (
    Object.hasOwn(selected, 'contentEncoding') &&
    !isIdentityEncoding(selected.contentEncoding)
  ) {
    throw new Error(
      'Invalid Chromium snapshot archive metadata content encoding.'
    );
  }
  const crc32c = readSnapshotChecksum(selected);
  return crc32c === undefined
    ? { name, mediaLink, size }
    : { name, mediaLink, size, crc32c };
}
