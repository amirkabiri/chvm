import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  compareVersions,
  fetchRevisions,
  fetchVersionMapping,
  mergeRevisionsWithVersions,
  resolveVersion,
  type Revision,
  type VersionMapping,
} from '../../src/lib/mapping.js';
import type { Version } from '../../src/manifest/shared/types.js';

const snapshotEndpoint = 'https://snapshots.example.test/objects';
const releasesEndpoint = 'https://releases.example.test/fetch_releases';

function version(
  label: string,
  milestone: number,
  revision: Version['chromium_main_branch_position']
): Version {
  return {
    version: label,
    milestone,
    chromium_main_branch_position: revision,
    channel: 'Stable',
    platform: 'Mac',
    hashes: {
      angle: '', chromium: '', devtools: '', pdfium: '',
      skia: '', v8: '', webrtc: '',
    },
    previous_version: '',
    time: 0,
  };
}

describe('mapping provider adapters (mocked fetch, no network)', () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    jest.replaceProperty(process, 'env', { ...process.env, no_proxy: '*' });
    fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('Unexpected request in offline mapping test');
    });
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it('sends the Mac snapshot prefix and follows the page token until the limit is met', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({
        prefixes: ['Mac_Arm/1465705/', 'Mac_Arm/not-a-revision/'],
        nextPageToken: 'next page/+',
      }))
      .mockResolvedValueOnce(Response.json({
        prefixes: ['Mac_Arm/1465706/', 'Mac_Arm/1465707/'],
        nextPageToken: 'unused',
      }));

    await expect(fetchRevisions({ baseUrl: snapshotEndpoint, limit: 2 })).resolves.toEqual([
      { revision: '1465705', platform: 'Mac_Arm' },
      { revision: '1465706', platform: 'Mac_Arm' },
    ]);

    const requests = fetchMock.mock.calls.map(([input]) => new URL(String(input)));
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.origin + request.pathname).toBe(snapshotEndpoint);
      expect(request.searchParams.get('delimiter')).toBe('/');
      expect(request.searchParams.get('prefix')).toBe('Mac_Arm/');
    }
    expect(requests[0].searchParams.has('pageToken')).toBe(false);
    expect(requests[1].searchParams.get('pageToken')).toBe('next page/+');
  });

  it('returns no revisions for a successful page with no prefixes', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await expect(fetchRevisions({ baseUrl: snapshotEndpoint })).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces an upstream snapshot error without another request', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(fetchRevisions({ baseUrl: snapshotEndpoint })).rejects.toThrow(
      'Failed to fetch revisions: HTTP 503'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends the selected release channel, platform, page size, and offset', async () => {
    const payload: VersionMapping[] = [{
      version: '138.0.7204.185',
      channel: 'Beta',
      platform: 'Windows',
      chromium_main_branch_position: 1465706,
    }];
    fetchMock.mockResolvedValueOnce(Response.json(payload));

    await expect(fetchVersionMapping({
      baseUrl: releasesEndpoint,
      channel: 'Beta',
      platform: 'Windows',
      limit: 5,
      offset: 10,
    })).resolves.toEqual(payload);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = new URL(String(fetchMock.mock.calls[0][0]));
    expect(request.origin + request.pathname).toBe(releasesEndpoint);
    expect(Object.fromEntries(request.searchParams)).toEqual({
      channel: 'Beta',
      platform: 'Windows',
      num: '5',
      offset: '10',
    });
  });

  it('returns no release mappings for a successful non-array response', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ releases: [] }));
    await expect(fetchVersionMapping({ baseUrl: releasesEndpoint })).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces an upstream release mapping error', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await expect(fetchVersionMapping({ baseUrl: releasesEndpoint })).rejects.toThrow(
      'Failed to fetch version mapping: HTTP 429'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('catalog mapping', () => {
  const newest = version('139.0.7258.3', 139, 1478000);
  const named = version('138.0.7204.185', 138, 1465706);
  const patch = version('138.0.7204.10', 138, 1465705);
  const oldest = version('137.0.7151.120', 137, null);
  const catalog = [newest, named, patch, oldest];

  it('joins known branch positions and leaves unmatched snapshot entries out', () => {
    const revisions: Revision[] = [
      { revision: '1465706', platform: 'Mac_Arm' },
      { revision: '1465705', platform: 'Mac_Arm' },
    ];
    const mappings: VersionMapping[] = [
      { version: named.version, channel: 'Stable', platform: 'Mac', chromium_main_branch_position: 1465706 },
      { version: '138.0.7204.50', channel: 'Beta', chromium_main_branch_position: 1465707 },
    ];

    expect(mergeRevisionsWithVersions(revisions, mappings)).toEqual([
      { version: '138.0.7204.185', revision: '1465706', channel: 'Stable', platform: 'Mac_Arm', hasVersion: true },
    ]);
  });

  it('resolves latest and oldest in a newest-first catalog', () => {
    expect(resolveVersion('latest', catalog)).toBe(newest);
    expect(resolveVersion('oldest', catalog)).toBe(oldest);
  });

  it('prefers the full version over a prefix match', () => {
    expect(resolveVersion(patch.version, catalog)).toBe(patch);
    expect(resolveVersion('138', catalog)).toBe(named);
    expect(resolveVersion('138.0', catalog)).toBe(named);
    expect(resolveVersion('138.0.7204', catalog)).toBe(named);
  });

  it.each(['1', '13', '138.0.72', '138.0.7204.18', '138.', ''])(
    'does not select a browser for incomplete selector %j',
    query => expect(resolveVersion(query, catalog)).toBeNull()
  );

  it('resolves a complete positive branch position, not its prefix', () => {
    expect(resolveVersion('1465706', catalog)).toBe(named);
    expect(resolveVersion('146570', catalog)).toBeNull();
    expect(resolveVersion('0', catalog)).toBeNull();
  });

  it('returns no result for unknown selectors or an empty catalog', () => {
    expect(resolveVersion('999.0.0.0', catalog)).toBeNull();
    expect(resolveVersion('latest', [])).toBeNull();
    expect(resolveVersion('oldest', [])).toBeNull();
  });

  it('compares numeric components rather than using lexicographic order', () => {
    expect(compareVersions('9.0.0.0', '10.0.0.0')).toBeLessThan(0);
    expect(compareVersions('138.0.7204.185', '138.0.7204.10')).toBeGreaterThan(0);
    expect(compareVersions('138.0.7204.0', '138.0.7204')).toBe(0);
    expect(compareVersions('138.0.7204', '138.0.7204.1')).toBeLessThan(0);
  });
});
