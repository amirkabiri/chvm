import { pinMacSnapshotArchive, windowsChromium70Archive } from '../../src/lib/snapshot-archive-metadata.js';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  downloadSnapshotArchive,
  downloadWithProgress,
  fetchRevisionArchive,
  retryFetch,
  streamDownload,
  validateDownload,
  type DownloadProgress,
} from '../../src/lib/downloader.js';
import { decodeSnapshotArchive, type SnapshotArchive } from '../../src/lib/snapshot-archive-metadata.js';

const host = `${process.platform}/${process.arch}`;
const target = host === 'darwin/arm64'
  ? { prefix: 'Mac_Arm', archive: 'chrome-mac.zip' }
  : host === 'win32/x64'
    ? { prefix: 'Win_x64', archive: 'chrome-win.zip' }
    : undefined;
const assetUrl = 'https://archive.example.test/fixture.zip';
const marker = Buffer.from([0, 255, 42, 1, 128]);
const revision = '1465706';
const macObject = `Mac_Arm/${revision}/chrome-mac.zip`;
const winObject = `Win_x64/${revision}/chrome-win.zip`;
const macMediaLink = mediaLinkFor(macObject, 'https://www.googleapis.com/download', 'generation=1748311592304084&alt=media');

const checkText = '123456789';
// Standard CRC32C check vector: 0xe3069283, encoded as four big-endian bytes.
const checkCrc32c = '4waSgw==';
const snapshot = { name: macObject, mediaLink: macMediaLink, size: checkText.length, crc32c: checkCrc32c };
const reviewedGeneration = '1535669834391189';
const reviewedMediaLink = mediaLinkFor(
  macObject, 'https://storage.googleapis.com/download', 'alt=media&generation=' + reviewedGeneration
);

function mediaLinkFor(
  name: string,
  origin: string,
  query: string
): string {
  return `${origin}/storage/v1/b/chromium-browser-snapshots/o/${encodeURIComponent(name)}?${query}`;
}

function fixtureStream(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.from(marker.subarray(0, 2)));
      controller.enqueue(Uint8Array.from(marker.subarray(2)));
      controller.close();
    },
  });
}

describe('selected Chromium archive metadata', () => {
  it.each<['Mac_Arm' | 'Win_x64', string, string]>([
    ['Mac_Arm', macObject, macMediaLink],
    ['Mac_Arm', macObject, macMediaLink.replace('.com/', '.com:443/')],
    ['Win_x64', winObject, mediaLinkFor(winObject, 'https://storage.googleapis.com', 'alt=media')],
    ['Win_x64', winObject, mediaLinkFor(winObject, 'https://content-storage.googleapis.com/download', 'alt=media')],
  ])('selects the exact %s archive and preserves the official media URL', (platform, name, mediaLink) => {
    expect(decodeSnapshotArchive({
      items: [
        { name: `${name}.backup` },
        { name: 'unrelated.zip' },
        { name, mediaLink, size: '9', crc32c: checkCrc32c, contentEncoding: 'identity' },
      ],
    }, platform, revision)).toEqual({ name, mediaLink, size: 9, crc32c: checkCrc32c });
  });

  it.each<[string, unknown]>([
    ['null envelope', null],
    ['array envelope', []],
    ['non-array items', { items: { name: macObject } }],
    ['null items', { items: null }],
    ['null item', { items: [null] }],
    ['non-string item name', { items: [{ name: 1234 }] }],
  ])('rejects %s without exposing the payload', (_label, payload) => {
    expect(() => decodeSnapshotArchive(payload, 'Mac_Arm', revision))
      .toThrow(/^Invalid Chromium snapshot metadata listing\.$/);
  });

  it.each([{ kind: 'storage#objects' }, { kind: 'storage#objects', items: [] }])(
    'reports no files for a valid listing with omitted or empty items',
    payload => expect(() => decodeSnapshotArchive(payload, 'Mac_Arm', revision))
      .toThrow('No files found for revision 1465706')
  );

  it('does not treat near matches, other revisions or other platforms as the requested object', () => {
    expect(() => decodeSnapshotArchive({
      items: [
        { name: `${macObject}.backup` },
        { name: 'Mac_Arm/1048383/chrome-mac.zip' },
        { name: 'Win_x64/1465706/chrome-mac.zip' },
        { name: 'chrome-mac.zip' },
      ],
    }, 'Mac_Arm', revision)).toThrow('No exact Chromium snapshot archive');
  });

  it('keeps the reviewed Windows M70 object outside the ordinary selector', () => {
    const pin = windowsChromium70Archive();
    expect(Object.isFrozen(pin)).toBe(true);
    expect(pin).toEqual({
      name: 'Win_x64/587811/chrome-win32.zip',
      mediaLink: 'https://storage.googleapis.com/download/storage/v1/b/chromium-browser-snapshots/o/Win_x64%2F587811%2Fchrome-win32.zip?alt=media&generation=1535669834391189',
      generation: '1535669834391189',
      size: 136728839,
      crc32c: 'sv3WIw==',
      sha256: 'fe5c6fc33db8d69c3270a22d6569fe5e9f2afb24cb0b7a0a451793c521ab6eef',
    });
    expect(() => decodeSnapshotArchive({ items: [{ ...pin, size: String(pin.size) }] }, 'Win_x64', '587811'))
      .toThrow('No exact Chromium snapshot archive');
  });

  it('never treats remote listing or custom metadata SHA-256 fields as review pins', () => {
    const remote = {
      name: winObject,
      mediaLink: mediaLinkFor(winObject, 'https://storage.googleapis.com', 'alt=media'),
      size: '9',
      sha256: '0'.repeat(64),
      metadata: { sha256: '1'.repeat(64) },
    };
    expect(decodeSnapshotArchive({ items: [remote] }, 'Win_x64', revision)).toEqual({
      name: remote.name, mediaLink: remote.mediaLink, size: 9,
    });
  });

  it('does not choose between duplicate exact rows', () => {
    const item = { name: macObject, mediaLink: macMediaLink };
    expect(() => decodeSnapshotArchive({ items: [item, item] }, 'Mac_Arm', revision))
      .toThrow('Multiple exact Chromium snapshot archives');
  });

  it('allows only a truly absent CRC32C to fall back to verified length', () => {
    expect(decodeSnapshotArchive({
      items: [{ name: macObject, mediaLink: macMediaLink, size: '9' }],
    }, 'Mac_Arm', revision)).toStrictEqual({ name: macObject, mediaLink: macMediaLink, size: 9 });
  });

  it.each<[string, unknown]>([
    ['missing', undefined],
    ['non-string', 9],
    ['zero', '0'],
    ['negative', '-9'],
    ['leading zero', '09'],
    ['trailing newline', '9\n'],
    ['fractional', '9.0'],
    ['unsafe integer', '9007199254740992'],
  ])('rejects a %s stored size', (_label, size) => {
    expect(() => decodeSnapshotArchive({
      items: [{ name: macObject, mediaLink: macMediaLink, size }],
    }, 'Mac_Arm', revision)).toThrow(/^Invalid Chromium snapshot archive metadata size\.$/);
  });

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['empty', ''],
    ['wrong length', 'MTIzNA='],
    ['non-canonical pad bits', '4waSgx=='],
    ['URL-safe alphabet', '-waSgw=='],
    ['missing padding', '4waSgw'],
  ])('refuses present %s CRC32C rather than falling back to length', (_label, crc32c) => {
    expect(() => decodeSnapshotArchive({
      items: [{ name: macObject, mediaLink: macMediaLink, size: '9', crc32c }],
    }, 'Mac_Arm', revision)).toThrow(/^Invalid Chromium snapshot archive metadata CRC32C\.$/);
  });

  it.each<[string, unknown]>([['gzip', 'gzip'], ['null', null], ['empty', '']])(
    'refuses %s stored content encoding',
    (_label, contentEncoding) => {
      expect(() => decodeSnapshotArchive({
        items: [{ name: macObject, mediaLink: macMediaLink, size: '9', contentEncoding }],
      }, 'Mac_Arm', revision)).toThrow(/^Invalid Chromium snapshot archive metadata content encoding\.$/);
    }
  );

  it.each<[string, unknown]>([
    ['missing URL', undefined],
    ['non-HTTPS URL', macMediaLink.replace('https:', 'http:')],
    ['unknown origin', macMediaLink.replace('www.googleapis.com', 'archive.example.test')],
    ['wrong object', mediaLinkFor(winObject, 'https://www.googleapis.com/download', 'alt=media')],
    ['wrong bucket', macMediaLink.replace('chromium-browser-snapshots', 'archive-fixture')],
    ['non-default port', macMediaLink.replace('.com/', '.com:8443/')],
    ['credentials', macMediaLink.replace('https://', 'https://fixture@')],
    ['fragment', `${macMediaLink}#fixture`],
    ['missing media mode', macMediaLink.replace('&alt=media', '')],
    ['multiple media modes', `${macMediaLink}&alt=json`],
    ['non-decimal generation', macMediaLink.replace('1748311592304084', 'fixture')],
    ['empty generation', macMediaLink.replace('1748311592304084', '')],
    ['zero generation', macMediaLink.replace('1748311592304084', '0')],
    ['leading zero generation', macMediaLink.replace('1748311592304084', '01748311592304084')],
    ['multiple generations', `${macMediaLink}&generation=1`],
  ])('rejects %s on an exact row without exposing the URL', (_label, mediaLink) => {
    expect(() => decodeSnapshotArchive({ items: [{ name: macObject, mediaLink }] }, 'Mac_Arm', revision))
      .toThrow(/^Invalid Chromium snapshot archive download URL\.$/);
  });
});

describe(`downloader with guarded fetch and local fixtures (${host})`, () => {
  let home: string;
  let outputPath: string;
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'chvm-downloader-'));
    outputPath = join(home, 'fixture.zip');
    jest.replaceProperty(process, 'env', { ...process.env, no_proxy: '*' });
    fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('Unexpected request in offline downloader test');
    });
  });

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    await rm(home, { recursive: true, force: true });
  });

  it.each([true, false])('checks the pinned SHA-256 in the complete stream (%s)', async (correct) => {
    const generation = reviewedGeneration;
    const sha256 = correct
      ? '15e2b0d3c33891ebb0f1ef609ec419420c20e320ce94c65fbc8c3312448eb225'
      : '0'.repeat(64);
    fetchMock.mockImplementation(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(checkText.slice(0, 3)));
        controller.enqueue(new TextEncoder().encode(checkText.slice(3)));
        controller.close();
      },
    }), {
      headers: { 'x-goog-generation': generation, 'content-length': String(checkText.length) },
    }));
    const result = downloadSnapshotArchive({ ...snapshot, mediaLink: reviewedMediaLink, generation, sha256 }, outputPath);
    if (correct) {
      await expect(result).resolves.toBeUndefined();
      expect(await readFile(outputPath, 'utf8')).toBe(checkText);
    } else {
      // The content length, generation, and CRC32C all agree; only SHA-256 disagrees.
      await expect(result).rejects.toThrow('SHA-256 did not match the pin');
    }
  });

  it.each([
    { generation: '1535669834391189', sha256: '' },
    { generation: '1535669834391189', sha256: 'a'.repeat(63) },
    { generation: '1535669834391189', sha256: 'A'.repeat(64) },
    { generation: '01', sha256: 'a'.repeat(64) },
    { generation: undefined, sha256: 'a'.repeat(64) },
  ])('rejects a malformed strong pin before network or staging (%j)', async (pin) => {
    await expect(downloadSnapshotArchive({ ...snapshot, mediaLink: reviewedMediaLink, ...pin }, outputPath))
      .rejects.toThrow('Invalid generation-pinned Chromium snapshot archive SHA-256.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(existsSync(outputPath)).toBe(false);
  });

  it.each([
    ['wrong', 'alt=media&generation=1535669834391190'],
    ['missing', 'alt=media'],
    ['duplicate', 'alt=media&generation=' + reviewedGeneration + '&generation=' + reviewedGeneration],
  ])('rejects a %s media URL generation for a strong pin before fetch', async (_label, query) => {
    const mediaLink = mediaLinkFor(macObject, 'https://storage.googleapis.com/download', query);
    await expect(downloadSnapshotArchive({
      ...snapshot, mediaLink, generation: reviewedGeneration, sha256: 'a'.repeat(64),
    }, outputPath)).rejects.toThrow('Invalid generation-pinned Chromium snapshot archive SHA-256.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(existsSync(outputPath)).toBe(false);
  });

  it('keeps the admitted digest if the original input changes during transport', async () => {
    const pin = { ...snapshot, mediaLink: reviewedMediaLink, generation: reviewedGeneration, sha256: '0'.repeat(64) };
    fetchMock.mockImplementation(async () => {
      pin.sha256 = '15e2b0d3c33891ebb0f1ef609ec419420c20e320ce94c65fbc8c3312448eb225';
      return new Response(checkText, { headers: { 'x-goog-generation': pin.generation } });
    });
    await expect(downloadSnapshotArchive(pin, outputPath))
      .rejects.toThrow('SHA-256 did not match the pin');
  });

  function runChildFixture(fixture: string): void {
    // A regressed early sink error can terminate Node. Isolate these checks
    // so the failure is reported by Jest instead of crashing its own process.
    const script = `
      import assert from 'node:assert/strict';
      import { join } from 'node:path';
      import { downloadSnapshotArchive, downloadWithProgress } from ${JSON.stringify(new URL('../../src/lib/downloader.ts', import.meta.url).href)};
      const home = ${JSON.stringify(home)};
      const outputPath = ${JSON.stringify(outputPath)};
      const assetUrl = ${JSON.stringify(assetUrl)};
      process.env.no_proxy = '*';
      function useMockResponse(response) {
        globalThis.fetch = async input => {
          assert.equal(String(input), assetUrl);
          return response;
        };
      }
      ${fixture}
    `;
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      encoding: 'utf8',
      timeout: 10_000,
    });
  }

  (target ? it : it.skip)('requests metadata for exactly the native snapshot prefix and revision', async () => {
    const name = `${target!.prefix}/${revision}/${target!.archive}`;
    const mediaLink = mediaLinkFor(name, 'https://www.googleapis.com/download', 'generation=1748311592304084&alt=media');
    fetchMock.mockResolvedValueOnce(Response.json({
      kind: 'storage#objects',
      items: [{ kind: 'storage#object', name, mediaLink, size: '9', crc32c: checkCrc32c }],
    }));

    await expect(fetchRevisionArchive(revision)).resolves.toEqual({ name, mediaLink, size: 9, crc32c: checkCrc32c });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin).toBe('https://www.googleapis.com');
    expect(url.pathname).toBe('/storage/v1/b/chromium-browser-snapshots/o');
    expect(url.searchParams.get('delimiter')).toBe('/');
    expect(url.searchParams.get('prefix')).toBe(`${target!.prefix}/${revision}/`);
    expect(url.searchParams.get('fields')).toContain('size,crc32c,contentEncoding');
  });

  (target ? it : it.skip)('distinguishes HTTP errors, empty listings, and malformed JSON', async () => {
    const revision = '1465706';
    const cancel = jest.fn<() => void>();
    const unusedBody = new ReadableStream<Uint8Array>({ cancel });
    fetchMock
      .mockResolvedValueOnce(new Response(unusedBody, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(new Response('fixture, not JSON'));

    await expect(fetchRevisionArchive(revision)).rejects.toThrow('HTTP 404');
    expect(cancel).toHaveBeenCalledTimes(1);
    await expect(fetchRevisionArchive(revision)).rejects.toThrow(`No files found for revision ${revision}`);
    await expect(fetchRevisionArchive(revision)).rejects.toThrow(/^Invalid Chromium snapshot metadata JSON\.$/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  (target ? it.skip : it)('rejects unsupported snapshot targets before any metadata request', async () => {
    await expect(fetchRevisionArchive('1465706')).rejects.toThrow(
      `Unsupported platform: ${process.platform} ${process.arch}`
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([{ 'content-encoding': 'identity', 'content-length': '9' }, undefined])(
    'verifies exact bytes and CRC32C in one stream with or without optional headers',
    async headers => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from(checkText.slice(0, 3)));
          controller.enqueue(Buffer.from(checkText.slice(3)));
          controller.close();
        },
      });
      fetchMock.mockResolvedValueOnce(new Response(body, { headers }));
      const progress: DownloadProgress[] = [];

      await downloadSnapshotArchive(snapshot, outputPath, sample => progress.push(sample));

      expect(await readFile(outputPath, 'utf8')).toBe(checkText);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe(macMediaLink);
      expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('accept-encoding')).toBe('identity');
      expect(progress).toEqual([
        { downloaded: 3, total: 9, percentage: 33 },
        { downloaded: 9, total: 9, percentage: 100 },
      ]);
    }
  );

  it('constructs a fixed native Mac snapshot URL from the exact generation pin', () => {
    const pin = { prefix: 'Mac_Arm' as const, revision: '1552476', generation: '1764642133009466',
      size: 154101580, crc32c: '3pftvw==' };
    const result = pinMacSnapshotArchive(pin);
    const url = new URL(result.mediaLink);
    expect(result.name).toBe('Mac_Arm/1552476/chrome-mac.zip');
    expect(url.origin).toBe('https://storage.googleapis.com');
    expect(url.searchParams.get('generation')).toBe(pin.generation);
    expect(url.pathname.endsWith('/Mac_Arm%2F1552476%2Fchrome-mac.zip')).toBe(true);
    expect(() => pinMacSnapshotArchive({ ...pin, revision: '../1552476' })).toThrow('Invalid generation-pinned');
    expect(() => pinMacSnapshotArchive({ ...pin, crc32c: 'AAAA' })).toThrow('Invalid generation-pinned');
  });

  it('accepts a generation-pinned archive only when the same receipt is returned', async () => {
    const generation = '1764642133009466';
    fetchMock.mockResolvedValueOnce(new Response(checkText, { headers: { 'x-goog-generation': generation } }));
    await expect(downloadSnapshotArchive({ ...snapshot, generation }, outputPath)).resolves.toBeUndefined();
    expect(await readFile(outputPath, 'utf8')).toBe(checkText);
  });

  it.each([undefined, '1764642133009467'])(
    'rejects an absent or wrong generation before opening the destination (%s)',
    async value => {
      const generation = '1764642133009466';
      const cancel = jest.fn<() => void>();
      const body = new ReadableStream<Uint8Array>({ cancel });
      const headers = value === undefined ? undefined : { 'x-goog-generation': value };
      fetchMock.mockResolvedValueOnce(new Response(body, { headers }));
      await writeFile(outputPath, marker);
      await expect(downloadSnapshotArchive({ ...snapshot, generation }, outputPath)).rejects.toThrow('generation did not match');
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(await readFile(outputPath)).toEqual(marker);
    }
  );

  it('cancels an archive request waiting for headers without touching an existing file', async () => {
    await writeFile(outputPath, marker);
    const deadline = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      expect(ms).toBe(1_800_000);
      return deadline.signal;
    });
    fetchMock.mockImplementationOnce((_input, options) => {
      return new Promise((_resolve, reject) => {
        expect(options?.signal).toBe(deadline.signal);
        deadline.signal.addEventListener('abort', () => reject(deadline.signal.reason), { once: true });
        deadline.abort(new DOMException('private fixture reason', 'TimeoutError'));
      });
    });

    await expect(downloadSnapshotArchive(snapshot, outputPath))
      .rejects.toThrow('Chromium snapshot archive download timed out after 30 minutes.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await readFile(outputPath)).toEqual(marker);
  });

  it('uses one archive deadline across redirects and a body stalled after progress', () => {
    runChildFixture(`
      import { createServer } from 'node:http';
      const deadline = new AbortController();
      AbortSignal.timeout = ms => {
        assert.equal(ms, 1_800_000);
        return deadline.signal;
      };
      const originalFetch = globalThis.fetch;
      const seen = [];
      const server = createServer((request, response) => {
        if (request.url === '/first') {
          response.writeHead(302, { Location: '/stalled' }).end();
        } else if (request.url === '/stalled') {
          response.writeHead(200, { 'Content-Length': '9' });
          response.write('123');
        } else response.writeHead(404).end();
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const origin = 'http://127.0.0.1:' + server.address().port;
      globalThis.fetch = (input, options) => {
        assert.equal(new URL(input).origin, origin);
        assert.equal(options.signal, deadline.signal);
        seen.push(new URL(input).pathname);
        return originalFetch(input, options);
      };
      try {
        await assert.rejects(downloadSnapshotArchive({
          name: 'fixture.zip', mediaLink: origin + '/first', size: 9,
        }, outputPath, progress => {
          assert.equal(progress.downloaded, 3);
          deadline.abort(new DOMException('private fixture reason', 'TimeoutError'));
        }), { message: 'Chromium snapshot archive download timed out after 30 minutes.' });
        assert.deepEqual(seen, ['/first', '/stalled']);
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    `);
  });

  it('checks actual length when the metadata omits CRC32C', async () => {
    const lengthOnly: SnapshotArchive = { name: macObject, mediaLink: macMediaLink, size: 9 };
    fetchMock.mockResolvedValueOnce(new Response(checkText));
    await expect(downloadSnapshotArchive(lengthOnly, outputPath)).resolves.toBeUndefined();
    expect(await readFile(outputPath, 'utf8')).toBe(checkText);

    fetchMock.mockResolvedValueOnce(new Response(checkText.slice(0, -1)));
    await expect(downloadSnapshotArchive(lengthOnly, outputPath))
      .rejects.toThrow('Chromium snapshot archive length did not match metadata.');
  });

  it('rejects changed bytes of the exact expected length without a retry or fallback', async () => {
    fetchMock.mockResolvedValueOnce(new Response('12345678X', { headers: { 'content-length': '9' } }));
    await expect(downloadSnapshotArchive(snapshot, outputPath))
      .rejects.toThrow('Chromium snapshot archive CRC32C did not match metadata.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each<[string, string]>([
    ['short', '12345678'],
    ['overlong', '123456789X'],
  ])('rejects a %s stream regardless of its declared Content-Length', async (label, text) => {
    fetchMock.mockResolvedValueOnce(new Response(text, { headers: { 'content-length': '9' } }));
    const progress = jest.fn();
    await expect(downloadSnapshotArchive(snapshot, outputPath, progress))
      .rejects.toThrow('Chromium snapshot archive length did not match metadata.');
    if (label === 'overlong') {
      // The single overflowing chunk is rejected before reaching the writer.
      expect(progress).not.toHaveBeenCalled();
      if (existsSync(outputPath)) expect(await readFile(outputPath)).toHaveLength(0);
    }
  });

  it.each<[string, ResponseInit, string]>([
    ['206 response', { status: 206 }, 'HTTP 200 without Content-Range'],
    ['200 with Content-Range', { headers: { 'content-range': 'bytes 0-8/9' } }, 'HTTP 200 without Content-Range'],
    ['transformed body', { headers: { 'content-encoding': 'gzip' } }, 'identity content encoding'],
    ['wrong header length', { headers: { 'content-length': '8' } }, 'Content-Length did not match metadata'],
    ['malformed header length', { headers: { 'content-length': '9, 9' } }, 'Content-Length did not match metadata'],
  ])('cancels %s without opening a destination', async (_label, init, error) => {
    await writeFile(outputPath, marker);
    const cancel = jest.fn<() => void>();
    const body = new ReadableStream<Uint8Array>({ cancel });
    fetchMock.mockResolvedValueOnce(new Response(body, init));

    await expect(downloadSnapshotArchive(snapshot, outputPath)).rejects.toThrow(error);

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await readFile(outputPath)).toEqual(marker);
  });

  it('writes every byte and reports increasing progress up to 100%', async () => {
    fetchMock.mockResolvedValueOnce(new Response(fixtureStream(), {
      headers: { 'content-length': String(marker.length) },
    }));
    const progress: DownloadProgress[] = [];

    await downloadWithProgress(assetUrl, outputPath, sample => progress.push(sample));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(assetUrl);
    expect(await readFile(outputPath)).toEqual(marker);
    expect(progress).toEqual([
      { downloaded: 2, total: 5, percentage: 40 },
      { downloaded: 5, total: 5, percentage: 100 },
    ]);
  });

  it('writes the same bytes even when the server does not declare total length', async () => {
    fetchMock.mockResolvedValueOnce(new Response(fixtureStream()));
    const progress = jest.fn();

    await downloadWithProgress(assetUrl, outputPath, progress);

    expect(await readFile(outputPath)).toEqual(marker);
    expect(progress).not.toHaveBeenCalled();
  });

  it('does not create an output file for an HTTP error', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));

    await expect(downloadWithProgress(assetUrl, outputPath)).rejects.toThrow('HTTP 503');

    expect(existsSync(outputPath)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not open any destination when a successful response has no body', async () => {
    await writeFile(outputPath, marker);

    // Check from the parent after the child exits, so a late asynchronous
    // open in the old implementation cannot race ahead of the assertions.
    runChildFixture(`
      useMockResponse(new Response(null, { status: 200 }));
      await assert.rejects(downloadWithProgress(assetUrl, outputPath), /Response body is null/);
      await assert.rejects(downloadWithProgress(assetUrl, outputPath + '.missing'), /Response body is null/);
    `);

    expect(await readFile(outputPath)).toEqual(marker);
    expect(existsSync(outputPath + '.missing')).toBe(false);
  });

  it('rejects and cancels a waiting response when opening the destination fails', () => {
    runChildFixture(`
      let canceled = false;
      useMockResponse(new Response(new ReadableStream({
        pull() { return new Promise(() => {}); },
        cancel() { canceled = true; },
      })));
      await assert.rejects(downloadWithProgress(assetUrl, join(home, 'missing', 'archive.zip')), { code: 'ENOENT' });
      assert.equal(canceled, true);
    `);
  });

  it('reports a body interruption after its first progress sample', async () => {
    const failure = new Error('fixture body stopped');
    let stop!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from(marker.subarray(0, 2)));
        stop = () => controller.error(failure);
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(body, {
      headers: { 'content-length': String(marker.length) },
    }));
    const progress: DownloadProgress[] = [];
    await expect(downloadWithProgress(assetUrl, outputPath, sample => {
      progress.push(sample);
      stop();
    })).rejects.toBe(failure);

    expect(progress).toEqual([{ downloaded: 2, total: 5, percentage: 40 }]);
  });

  it('rejects if the progress callback throws', async () => {
    const failure = new Error('fixture callback stopped');
    fetchMock.mockResolvedValueOnce(new Response(fixtureStream(), {
      headers: { 'content-length': String(marker.length) },
    }));
    await expect(downloadWithProgress(assetUrl, outputPath, () => { throw failure; })).rejects.toBe(failure);
  });

  it('lets file backpressure pace an eager response body', () => {
    runChildFixture(`
      import { WriteStream } from 'node:fs';
      import { stat } from 'node:fs/promises';
      const chunkBytes = 256 * 1024;
      const chunkCount = 16;
      let pulled = 0;
      let pulledAtFirstDrain;
      let observing = false;
      const write = WriteStream.prototype.write;
      WriteStream.prototype.write = function (...args) {
        if (!observing) {
          observing = true;
          this.once('drain', () => { pulledAtFirstDrain = pulled; });
        }
        return write.apply(this, args);
      };
      useMockResponse(new Response(new ReadableStream({
        pull(controller) {
          if (pulled === chunkCount) controller.close();
          else {
            pulled++;
            controller.enqueue(new Uint8Array(chunkBytes));
          }
        },
      })));
      await downloadWithProgress(assetUrl, outputPath);
      assert.ok(pulledAtFirstDrain > 0 && pulledAtFirstDrain < chunkCount);
      assert.equal((await stat(outputPath)).size, chunkCount * chunkBytes);
    `);
  });

  it('returns response bytes as a stream', async () => {
    fetchMock.mockResolvedValueOnce(new Response(fixtureStream()));

    const stream = await streamDownload(assetUrl);

    expect(stream).not.toBeNull();
    expect(Buffer.from(await new Response(stream).arrayBuffer())).toEqual(marker);
    expect(fetchMock.mock.calls[0][0]).toBe(assetUrl);
  });

  it('rejects a non-OK response before returning a stream', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(streamDownload(assetUrl)).rejects.toThrow('HTTP 404');
  });

  it('retries after 20 ms and 40 ms using a controlled clock', async () => {
    jest.useFakeTimers();
    const attempt = jest.fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('first failure'))
      .mockRejectedValueOnce(new Error('second failure'))
      .mockResolvedValueOnce('downloaded');
    const result = retryFetch(attempt, { retries: 3, delay: 20, backoff: 2 });

    expect(attempt).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(19);
    expect(attempt).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(attempt).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(39);
    expect(attempt).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe('downloaded');
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it('exhausts exactly the retry budget and rethrows the last error', async () => {
    jest.useFakeTimers();
    const lastError = new Error('final failure');
    const attempt = jest.fn<() => Promise<never>>()
      .mockRejectedValueOnce(new Error('first failure'))
      .mockRejectedValueOnce(new Error('second failure'))
      .mockRejectedValueOnce(lastError);
    const check = expect(retryFetch(attempt, { retries: 2 })).rejects.toBe(lastError);

    await jest.runAllTimersAsync();
    await check;

    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it('returns the exact validated file size', async () => {
    await writeFile(outputPath, marker);
    await expect(validateDownload(outputPath, { expectedSize: 5 })).resolves.toEqual({
      valid: true, size: 5,
    });
  });

  it('rejects a file whose size does not match the expected number of bytes', async () => {
    await writeFile(outputPath, marker);
    await expect(validateDownload(outputPath, { expectedSize: 10 })).rejects.toThrow(
      'File size mismatch: expected 10, got 5'
    );
  });

  it('rejects a missing file', async () => {
    await expect(validateDownload(outputPath)).rejects.toThrow('Downloaded file does not exist');
  });
});
