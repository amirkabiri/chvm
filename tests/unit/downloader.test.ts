import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  downloadWithProgress,
  fetchRevisionMetadata,
  retryFetch,
  streamDownload,
  validateDownload,
  type DownloadProgress,
  type RevisionMetadata,
} from '../../src/lib/downloader.js';

const host = `${process.platform}/${process.arch}`;
const target = host === 'darwin/arm64'
  ? { prefix: 'Mac_Arm', archive: 'chrome-mac.zip' }
  : host === 'win32/x64'
    ? { prefix: 'Win_x64', archive: 'chrome-win.zip' }
    : undefined;
const assetUrl = 'https://archive.example.test/fixture.zip';
const marker = Buffer.from([0, 255, 42, 1, 128]);

function fixtureStream(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.from(marker.subarray(0, 2)));
      controller.enqueue(Uint8Array.from(marker.subarray(2)));
      controller.close();
    },
  });
}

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

  (target ? it : it.skip)('requests metadata for exactly the native snapshot prefix and revision', async () => {
    const revision = '1465706';
    const fixture: RevisionMetadata = {
      kind: 'storage#objects',
      items: [{
        kind: 'storage#object',
        name: `${target!.prefix}/${revision}/${target!.archive}`,
        mediaLink: assetUrl,
        size: String(marker.length),
        updated: '2026-01-01T00:00:00Z',
      }],
    };
    fetchMock.mockResolvedValueOnce(Response.json(fixture));

    await expect(fetchRevisionMetadata(revision)).resolves.toEqual(fixture);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin).toBe('https://www.googleapis.com');
    expect(url.pathname).toBe('/storage/v1/b/chromium-browser-snapshots/o');
    expect(url.searchParams.get('delimiter')).toBe('/');
    expect(url.searchParams.get('prefix')).toBe(`${target!.prefix}/${revision}/`);
  });

  (target ? it : it.skip)('distinguishes metadata HTTP errors from a successful empty listing', async () => {
    const revision = '1465706';
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));

    await expect(fetchRevisionMetadata(revision)).rejects.toThrow('HTTP 404');
    await expect(fetchRevisionMetadata(revision)).rejects.toThrow(`No files found for revision ${revision}`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  (target ? it.skip : it)('rejects unsupported snapshot targets before any metadata request', async () => {
    await expect(fetchRevisionMetadata('1465706')).rejects.toThrow(
      `Unsupported platform: ${process.platform} ${process.arch}`
    );
    expect(fetchMock).not.toHaveBeenCalled();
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
