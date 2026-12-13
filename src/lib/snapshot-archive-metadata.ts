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
  generation?: string;
  /** Review-pinned digest only; never populated from the remote listing. */
  sha256?: string;
}

export function pinMacSnapshotArchive(pin: {
  prefix: 'Mac' | 'Mac_Arm';
  revision: string;
  generation: string;
  size: number;
  crc32c: string;
}): Readonly<SnapshotArchive> {
  const crc = typeof pin.crc32c === 'string' ? Buffer.from(pin.crc32c, 'base64') : null;
  if ((pin.prefix !== 'Mac' && pin.prefix !== 'Mac_Arm') ||
    typeof pin.revision !== 'string' || !/^[1-9][0-9]{4,8}$/.test(pin.revision) ||
    typeof pin.generation !== 'string' || !/^[1-9][0-9]{9,19}$/.test(pin.generation) ||
    !Number.isSafeInteger(pin.size) || pin.size < 65_536 || pin.size > 1024 ** 3 ||
    crc?.length !== 4 || crc.toString('base64') !== pin.crc32c) {
    throw new Error('Invalid generation-pinned Mac Chromium archive.');
  }
  const name = `${pin.prefix}/${pin.revision}/chrome-mac.zip`;
  const url = new URL('https://storage.googleapis.com/download/storage/v1/b/chromium-browser-snapshots/o/' +
    encodeURIComponent(name));
  url.searchParams.set('alt', 'media');
  url.searchParams.set('generation', pin.generation);
  return Object.freeze({ name, mediaLink: url.href, size: pin.size,
    crc32c: pin.crc32c, generation: pin.generation });
}

interface ReviewedSnapshotPin extends SnapshotArchive {
  readonly generation: string;
  readonly crc32c: string;
  readonly sha256: string;
}

// Exact static qualification only. The ordinary Windows decoder must not
// select this historical ZIP name, and no CLI command enables the pin.
export function windowsChromium70Archive(): Readonly<ReviewedSnapshotPin> {
  const name = 'Win_x64/587811/chrome-win32.zip';
  const generation = '1535669834391189';
  const url = new URL('https://storage.googleapis.com/download/storage/v1/b/chromium-browser-snapshots/o/' +
    encodeURIComponent(name));
  url.searchParams.set('alt', 'media');
  url.searchParams.set('generation', generation);
  return Object.freeze({
    name, mediaLink: url.href, generation, size: 136728839, crc32c: 'sv3WIw==',
    sha256: 'fe5c6fc33db8d69c3270a22d6569fe5e9f2afb24cb0b7a0a451793c521ab6eef',
  });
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
