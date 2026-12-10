import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claimCachedReleaseNotice,
  eligibleForReleaseNotice,
  reserveReleaseCheck,
  runReleaseNoticeWorker,
} from '../../src/lib/release-notice.js';

const start = 1_000_000;
const minute = 60_000;
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'chvm-notice-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('cached release notice', () => {
  it('only considers an eligible interactive invocation and respects explicit offline inputs', () => {
    expect(eligibleForReleaseNotice({}, true)).toBe(true);
    expect(eligibleForReleaseNotice({}, false)).toBe(false);
    for (const env of [
      { CI: 'true' },
      { CI: 'false', GITHUB_ACTIONS: 'true' },
      { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
      { CHVM_DISABLE_UPDATE_CHECK: '1' },
      { NPM_CONFIG_OFFLINE: 'true' },
      { YARN_ENABLE_OFFLINE_MODE: 'true' },
      { NODE_OPTIONS: '--require user-boot.cjs' },
    ]) {
      expect(eligibleForReleaseNotice(env, true)).toBe(false);
    }
    expect(eligibleForReleaseNotice({ CI: 'false' }, true)).toBe(true);
  });

  it('reserves one attempt per rolling ten minutes even when no worker starts', () => {
    expect(reserveReleaseCheck(home, start)).toBeDefined();
    expect(reserveReleaseCheck(home, start + 10 * minute - 1)).toBeUndefined();
    expect(reserveReleaseCheck(home, start + 10 * minute)).toBeDefined();
    expect(reserveReleaseCheck(home, start + 5 * minute)).toBeUndefined();
  });

  it('admits only one of several simultaneous processes', async () => {
    const source = `
      import { reserveReleaseCheck } from './src/lib/release-notice.ts';
      const [home, now] = process.argv.slice(1);
      console.log(Boolean(reserveReleaseCheck(home, Number(now))));
    `;
    const reports = await Promise.all(
      Array.from(
        { length: 5 },
        () =>
          new Promise<string>((resolve, reject) => {
            const child = spawn(
              process.execPath,
              [
                '--import',
                'tsx',
                '--input-type=module',
                '--eval',
                source,
                home,
                String(start),
              ],
              { timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] }
            );
            let out = '',
              err = '';
            child.stdout.setEncoding('utf8').on('data', chunk => {
              out += chunk;
            });
            child.stderr.setEncoding('utf8').on('data', chunk => {
              err += chunk;
            });
            child.on('error', reject);
            child.on('close', status =>
              status === 0 ? resolve(out.trim()) : reject(new Error(err))
            );
          })
      )
    );
    expect(reports.filter(report => report === 'true')).toHaveLength(1);
    expect(reports.filter(report => report === 'false')).toHaveLength(4);
  }, 15_000);

  it('holds a delayed response for a future invocation and consumes the ticket just once', async () => {
    const ticket = reserveReleaseCheck(home, start)!;
    let requests = 0;
    let resolve!: (value: Response) => void;
    const pending = new Promise<Response>(accept => {
      resolve = accept;
    });
    const slow = runReleaseNoticeWorker({
      home,
      ticket,
      now: () => start,
      request: async (url, opts) => {
        requests++;
        expect(url).toBe('https://registry.npmjs.org/-/package/chvm/dist-tags');
        expect(opts?.rejectRedirects).toBe(true);
        expect(opts?.signal).toBeDefined();
        expect(opts?.headers).toEqual({
          Accept: 'application/json',
          'User-Agent': 'chvm',
        });
        return pending;
      },
    });
    expect(claimCachedReleaseNotice(home, '1.12.1', start)).toBeUndefined();
    await runReleaseNoticeWorker({
      home,
      ticket,
      now: () => start,
      request: async () => {
        requests++;
        throw new Error('duplicate worker should not reach transport');
      },
    });
    expect(requests).toBe(1);
    resolve(Response.json({ latest: '1.12.2' }));
    await slow;
    expect(claimCachedReleaseNotice(home, '1.12.2', start + 1)).toBeUndefined();
    expect(claimCachedReleaseNotice(home, '1.12.1', start + 1)).toBe('1.12.2');
    expect(claimCachedReleaseNotice(home, '1.12.1', start + 2)).toBeUndefined();
  });

  it('preserves the prior success on network failure, but never prints it once expired', async () => {
    const ticket = reserveReleaseCheck(home, start)!;
    await runReleaseNoticeWorker({
      home,
      ticket,
      now: () => start,
      request: async () => Response.json({ latest: '2.0.0' }),
    });
    const later = start + 10 * minute;
    await runReleaseNoticeWorker({
      home,
      ticket: reserveReleaseCheck(home, later)!,
      now: () => later,
      request: async () => {
        throw new Error('network unavailable');
      },
    });
    expect(
      claimCachedReleaseNotice(home, '1.0.0', start + 24 * 60 * minute)
    ).toBeUndefined();
    expect(claimCachedReleaseNotice(home, '1.0.0', later)).toBe('2.0.0');
  });

  it('does not show a release again after the public tag moves back and returns', async () => {
    const cache = async (latest: string, now: number) =>
      runReleaseNoticeWorker({
        home,
        ticket: reserveReleaseCheck(home, now)!,
        now: () => now,
        request: async () => Response.json({ latest }),
      });
    const rolling = 10 * minute;
    await cache('2.0.0', start);
    expect(claimCachedReleaseNotice(home, '1.0.0', start)).toBe('2.0.0');
    await cache('1.9.0', start + rolling);
    expect(
      claimCachedReleaseNotice(home, '1.0.0', start + rolling)
    ).toBeUndefined();
    await cache('2.0.0', start + 2 * rolling);
    expect(
      claimCachedReleaseNotice(home, '1.0.0', start + 2 * rolling)
    ).toBeUndefined();
    await cache('2.0.1', start + 3 * rolling);
    expect(claimCachedReleaseNotice(home, '1.0.0', start + 3 * rolling)).toBe(
      '2.0.1'
    );
  });

  it('skips expired and wrong tickets before calling transport', async () => {
    const ticket = reserveReleaseCheck(home, start)!;
    let requests = 0;
    const request = async () => {
      requests++;
      return Response.json({ latest: '2.0.0' });
    };
    await runReleaseNoticeWorker({
      home,
      ticket: 'invalid',
      now: () => start,
      request,
    });
    await runReleaseNoticeWorker({
      home,
      ticket,
      now: () => start + minute,
      request,
    });
    expect(requests).toBe(0);
  });

  it.each([
    ['prerelease', () => Response.json({ latest: '2.0.0-beta.1' })],
    [
      'oversized body',
      () => Response.json({ latest: '2.0.0', extra: 'x'.repeat(9000) }),
    ],
    ['malformed JSON', () => new Response('{')],
    ['HTTP error', () => new Response('', { status: 500 })],
  ])('does not cache a %s response', async (_label, factory) => {
    const ticket = reserveReleaseCheck(home, start)!;
    await runReleaseNoticeWorker({
      home,
      ticket,
      now: () => start,
      request: async () => factory(),
    });
    expect(claimCachedReleaseNotice(home, '1.0.0', start)).toBeUndefined();
  });

  it('steers around malformed state instead of launching a new check', async () => {
    const ticket = reserveReleaseCheck(home, start)!;
    writeFileSync(join(home, '.release-notice', 'state.json'), '{');
    expect(reserveReleaseCheck(home, start + 10 * minute)).toBeUndefined();
    let requests = 0;
    await runReleaseNoticeWorker({
      home,
      ticket,
      now: () => start,
      request: async () => {
        requests++;
        return Response.json({ latest: '2.0.0' });
      },
    });
    expect(requests).toBe(0);
  });
});
