import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
const version = {
  version: '143.0.7445.0',
  chromium_main_branch_position: 1523263,
  channel: 'Canary',
};

describe('chvm update (bundled CLI, offline)', () => {
  let home: string;
  let cache: string;
  let preload: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'chvm-update-'));
    cache = join(home, 'available.json');
    preload = join(home, 'mock-manifest.cjs');
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function runUpdate(mockFetch: string, ...args: string[]) {
    writeFileSync(preload, `globalThis.fetch = ${mockFetch};\n`);
    const result = spawnSync(
      process.execPath,
      ['--require', preload, cli, 'update', ...args],
      {
        encoding: 'utf8',
        env: { ...process.env, CHVM_HOME: home, NO_COLOR: '1' },
        timeout: 10_000,
      }
    );
    if (result.error) throw result.error;
    return result;
  }

  it('writes the cache after a delayed successful fetch', () => {
    const result = runUpdate(`async (url) => {
      if (!String(url).startsWith('https://raw.githubusercontent.com/amirkabiri/chvm/')) {
        throw new Error('unexpected manifest URL: ' + url);
      }
      await new Promise(resolve => setTimeout(resolve, 25));
      return Response.json(${JSON.stringify([version])});
    }`);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('1 versions available');
    expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([version]);
  });

  it('reports an HTTP failure without overwriting the cache', () => {
    writeFileSync(cache, JSON.stringify([version]));
    const result = runUpdate(
      'async () => Response.json([], { status: 503, statusText: "Unavailable" })'
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('HTTP 503');
    expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([version]);
  });

  it.each([
    ['invalid JSON', 'async () => new Response("broken JSON")'],
    ['wrong shape', 'async () => Response.json([{ version: "143" }])'],
    [
      'network failure',
      'async () => { throw new Error("connection refused"); }',
    ],
  ])('exits cleanly and retains its cache on %s', (_label, mockFetch) => {
    writeFileSync(cache, JSON.stringify([version]));
    const result = runUpdate(mockFetch, '--force');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Failed to update:');
    expect(result.stderr).not.toContain('triggerUncaughtException');
    expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([version]);
  });
});
