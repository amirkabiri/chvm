import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  installHistoricalSnapshot,
  locateHistoricalSnapshot,
  writeVerifiedHistoricalArchive,
} from '../../src/lib/historical-snapshot.js';

const expectedReceipt = {
  schemaVersion: 1,
  kind: 'isolated-historical-research',
  revision: '664998',
  platform: 'Win_x64',
  generation: '1559265393045561',
  bytes: 147359781,
  sha256: '2856c7bbf1a0bf682c772f6d553273dc26ff46d9d8bdf7915f236cb232302da8',
};

let workspace: string;
let directory: string;
let ordinaryHomes: readonly string[];

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'chvm-historical-tests-')));
  directory = join(workspace, 'explicit research directory');
  await mkdir(directory);
  ordinaryHomes = [join(workspace, 'default-home'), join(workspace, 'configured-home')];
});

afterEach(async () => {
  jest.restoreAllMocks();
  await rm(workspace, { recursive: true, force: true });
});

function forbidFetch() {
  return jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected fetch'));
}

describe('historical research root and hardcoded source', () => {
  it.each(['same', 'ancestor', 'descendant'])('rejects %s ordinary homes before fetching', async relation => {
    const fetch = forbidFetch();
    const overlap = relation === 'same' ? directory : relation === 'ancestor'
      ? workspace : join(directory, 'not-created-yet', 'ordinary-home');
    await expect(installHistoricalSnapshot(directory, [...ordinaryHomes, overlap])).rejects.toThrow(/overlap/);
    await expect(locateHistoricalSnapshot(directory, [...ordinaryHomes, overlap])).rejects.toThrow(/overlap/);
    expect(fetch).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  });

  it('rejects an alias of an ordinary home and an aliased research directory', async () => {
    const fetch = forbidFetch();
    const alias = join(workspace, 'alias');
    await symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(installHistoricalSnapshot(directory, [alias])).rejects.toThrow(/overlap/);
    await expect(installHistoricalSnapshot(alias, ordinaryHomes)).rejects.toThrow(/direct directory/);
    expect(fetch).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  });

  it('rejects relative or nonempty directories before fetching', async () => {
    const fetch = forbidFetch();
    await expect(installHistoricalSnapshot('relative', ordinaryHomes)).rejects.toThrow(/absolute/);
    await writeFile(join(directory, 'existing'), 'untouched');
    await expect(installHistoricalSnapshot(directory, ordinaryHomes)).rejects.toThrow(/empty/);
    expect(fetch).not.toHaveBeenCalled();
    expect(await readFile(join(directory, 'existing'), 'utf8')).toBe('untouched');
  });

  it('refuses redirects without using another URL or writing ordinary state', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, {
      status: 302,
      headers: { location: 'https://example.invalid/fixture.zip' },
    }));
    await expect(installHistoricalSnapshot(directory, ordinaryHomes)).rejects.toThrow(/redirect/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(
      'https://storage.googleapis.com/chromium-browser-snapshots/Win_x64/664998/chrome-win.zip?generation=1559265393045561'
    );
    expect(await readdir(workspace)).toEqual(['explicit research directory']);
    expect(await readdir(directory)).toEqual([]);
  });

  it('cleans staging without promotion when the pinned stream is incomplete', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('inert partial bytes', {
      headers: { 'x-goog-generation': expectedReceipt.generation },
    }));
    await expect(installHistoricalSnapshot(directory, ordinaryHomes)).rejects.toThrow(/size or SHA-256/);
    expect(await readdir(workspace)).toEqual(['explicit research directory']);
    expect(await readdir(directory)).toEqual([]);
  });
});

describe('historical archive stream verification', () => {
  const bytes = 'inert fixture';
  const expected = { generation: '123', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };

  it('writes the exact stream verified by its pinned byte count, generation and SHA-256', async () => {
    const response = new Response(bytes, {
      headers: { 'x-goog-generation': expected.generation, 'content-length': String(expected.bytes) },
    });
    const destination = join(directory, 'fixture.zip');
    await writeVerifiedHistoricalArchive(response, destination, expected);
    expect(await readFile(destination, 'utf8')).toBe(bytes);
  });

  it.each([
    { label: 'wrong generation', body: bytes, generation: '456', failure: /generation/ },
    { label: 'overlong body', body: bytes + '!', generation: '123', failure: /exceeded/ },
    { label: 'short body', body: bytes.slice(1), generation: '123', failure: /size or SHA-256/ },
    { label: 'changed same-length body', body: 'I' + bytes.slice(1), generation: '123', failure: /size or SHA-256/ },
  ])('rejects $label', async ({ body, generation, failure }) => {
    const response = new Response(body, { headers: { 'x-goog-generation': generation } });
    await expect(writeVerifiedHistoricalArchive(response, join(directory, 'fixture.zip'), expected))
      .rejects.toThrow(failure);
  });
});

describe('disjoint historical lookup', () => {
  async function fixture(machine: number, marker: typeof expectedReceipt = expectedReceipt): Promise<string> {
    const installation = join(directory, 'chromium-664998');
    const browserPath = join(installation, 'chrome-win');
    await mkdir(browserPath, { recursive: true });
    const synthetic = Buffer.alloc(90);
    synthetic.writeUInt16LE(0x5a4d, 0);
    synthetic.writeUInt32LE(64, 0x3c);
    synthetic.writeUInt32LE(0x4550, 64);
    synthetic.writeUInt16LE(machine, 68);
    synthetic.writeUInt16LE(2, 84);
    synthetic.writeUInt16LE(2, 86);
    synthetic.writeUInt16LE(0x020b, 88);
    const executable = join(browserPath, 'chrome.exe');
    await writeFile(executable, synthetic);
    await writeFile(join(installation, 'historical-research-receipt.json'), JSON.stringify({
      ...marker,
      executableSha256: createHash('sha256').update(synthetic).digest('hex'),
    }));
    return executable;
  }

  it('locates the pinned research layout from its receipt without fetching, executing or updating normal catalogs', async () => {
    const fetch = forbidFetch();
    const exe = await fixture(0x8664);
    expect(await locateHistoricalSnapshot(directory, ordinaryHomes)).toBe(exe);
    expect(fetch).not.toHaveBeenCalled();
    expect(await readdir(workspace)).toEqual(['explicit research directory']);
  });

  it('refuses executable changes when its receipt is unchanged', async () => {
    const exe = await fixture(0x8664);
    const synthetic = await readFile(exe);
    synthetic[25] = 1;
    await writeFile(exe, synthetic);
    await expect(locateHistoricalSnapshot(directory, ordinaryHomes)).rejects.toThrow(/receipt/);
  });

  it('refuses wrong executable architecture or wrong receipt', async () => {
    await fixture(0xaa64);
    await expect(locateHistoricalSnapshot(directory, ordinaryHomes)).rejects.toThrow(/AMD64/);
    await fixture(0x8664, { ...expectedReceipt, generation: 'wrong' });
    await expect(locateHistoricalSnapshot(directory, ordinaryHomes)).rejects.toThrow(/receipt/);
  });
});
