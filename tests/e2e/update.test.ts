import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { catalogPath, getManifestTarget } from '../../src/lib/chromium-catalog-target.js';

const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
const updatedVersion = {
  version: '144.0.7500.0',
  chromium_main_branch_position: 1530000,
  channel: 'Dev',
};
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
    const target = getManifestTarget();
    if (!target) throw new Error('Unsupported update test host');
    cache = catalogPath(home, target);
    preload = join(home, 'mock-manifest.cjs');
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function runFixture(mockFetch: string, args: string[], arch?: 'arm64' | 'x64', extra = '') {
    const host = arch
      ? `Object.defineProperty(process, 'platform', {value:'darwin'});
Object.defineProperty(process, 'arch', {value:'${arch}'});
`
      : '';
    writeFileSync(preload, host + extra + `\nglobalThis.fetch = ${mockFetch};\n`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:https?_proxy|all_proxy|no_proxy)$/i.test(key)
    ));
    const result = spawnSync(
      process.execPath,
      ['--require', preload, cli, ...args],
      {
        encoding: 'utf8',
        env: { ...env, CHVM_HOME: home, NO_COLOR: '1' },
        timeout: 10_000,
      }
    );
    if (result.error) throw result.error;
    return result;
  }

  function runUpdate(mockFetch: string, ...args: string[]) {
    return runFixture(mockFetch, ['update', ...args]);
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

  function setCacheTime(hoursFromNow: number) {
    const time = new Date(Date.now() + hoursFromNow * 60 * 60 * 1000);
    utimesSync(cache, time, time);
  }

  const refresh = `async () => Response.json(${JSON.stringify([updatedVersion])})`;

  it('uses a fresh valid cache without requesting a manifest', () => {
    const original = JSON.stringify([version]);
    writeFileSync(cache, original);
    const result = runUpdate('async () => { throw new Error("unexpected fetch"); }');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Using cached list (1 versions)');
    expect(readFileSync(cache, 'utf8')).toBe(original);
  });

  it('refreshes a local catalog over the cache limit even while it is fresh', () => {
    const input = JSON.stringify([version]);
    writeFileSync(cache, input + ' '.repeat(8 * 1024 * 1024 + 1 - Buffer.byteLength(input)));
    const result = runUpdate(refresh);
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain('Using cached list');
    expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([updatedVersion]);
  });

  it('forces a download and requests HTTP cache revalidation', () => {
    writeFileSync(cache, JSON.stringify([version]));
    const result = runUpdate(`async (_url, options) => {
      if (new Headers(options.headers).get('cache-control') !== 'no-cache') {
        throw new Error('expected a cache revalidation request');
      }
      return Response.json(${JSON.stringify([updatedVersion])});
    }`, '--force');
    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([updatedVersion]);
  });

  it.each([-2, 2])('refreshes a cache dated %s hours from now', (offset) => {
    writeFileSync(cache, JSON.stringify([version]));
    setCacheTime(offset);
    const result = runUpdate(refresh);
    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([updatedVersion]);
  });

  it.each(['broken JSON', '[{"version":"143"}]'])(
    'repairs a fresh but invalid cache (%s)',
    (invalid) => {
      writeFileSync(cache, invalid);
      const result = runUpdate(refresh);
      expect(result.status).toBe(0);
      expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([updatedVersion]);
    }
  );

  it('restores usable list output after a forced refresh of a damaged catalog', () => {
    writeFileSync(join(home, 'available.json'), JSON.stringify([version, null]));
    const before = runBuiltCli(['ls', '--json'], home);
    expect(before.status).toBe(1);
    expect(before.stderr).toContain('chvm update --force');

    const update = runUpdate(refresh, '--force');
    expect(update.status).toBe(0);
    const after = runBuiltCli(['ls', '--json'], home);
    expect(after.status).toBe(0);
    expect(JSON.parse(after.stdout)).toEqual({ available: [updatedVersion], installed: {} });
  });

  const expectedNonEmpty =
    (process.platform === 'darwin' && process.arch === 'arm64') ||
    (process.platform === 'win32' && process.arch === 'x64');

  it('reports an empty download only on metadata-only hosts', () => {
    const original = JSON.stringify([version]);
    writeFileSync(cache, original);
    const result = runUpdate('async () => Response.json([])', '--force');

    if (expectedNonEmpty) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Empty Chromium version manifest');
      expect(result.stderr).not.toContain('No Chromium versions are available in this catalog.');
      expect(readFileSync(cache, 'utf8')).toBe(original);
    } else {
      expect(result.status).toBe(0);
      expect(result.stderr).toContain('No Chromium versions are available in this catalog.');
      expect(result.stderr).not.toContain('Updated!');
      expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([]);
    }
  });

  it('refreshes a fresh empty cache only on managed hosts', () => {
    const original = ' [ ]\n';
    writeFileSync(cache, original);
    const result = runUpdate(expectedNonEmpty ? refresh : 'async () => { throw new Error("unexpected fetch"); }');
    expect(result.status).toBe(0);

    if (expectedNonEmpty) {
      expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([updatedVersion]);
    } else {
      expect(result.stdout).toContain('Using cached list. No Chromium versions are available in this catalog.');
      expect(result.stdout).toContain('Use --force to refresh.');
      expect(readFileSync(cache, 'utf8')).toBe(original);
    }
  });

  it('reports an HTTP failure without overwriting the cache', () => {
    writeFileSync(cache, JSON.stringify([version]));
    setCacheTime(-2);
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

  it.each(['headers', 'body'])('preserves exact cache bytes when the manifest deadline expires during %s', phase => {
    const original = JSON.stringify([version], null, 1) + '\n';
    writeFileSync(cache, original);
    const result = runFixture(`async (url, options) => {
      assert.ok(String(url).startsWith('https://raw.githubusercontent.com/amirkabiri/chvm/'));
      assert.equal(options.signal, deadline.signal);
      const server = require('node:http').createServer((_request, response) => {
        if (${JSON.stringify(phase)} === 'headers') {
          deadline.abort(new DOMException('fixture deadline', 'TimeoutError'));
        } else {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.write('[');
        }
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      server.unref();
      try {
        const response = await nativeFetch('http://127.0.0.1:' + server.address().port, options);
        assert.equal(${JSON.stringify(phase)}, 'body');
        setImmediate(() => deadline.abort(new DOMException('fixture deadline', 'TimeoutError')));
        return response;
      } finally {
        server.close();
      }
    }`, ['update', '--force'], undefined, `
      const assert = require('node:assert/strict');
      const nativeFetch = globalThis.fetch;
      const deadline = new AbortController();
      AbortSignal.timeout = milliseconds => {
        assert.equal(milliseconds, 30_000);
        return deadline.signal;
      };
    `);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Chromium catalog download timed out after 30 seconds');
    expect(readFileSync(cache, 'utf8')).toBe(original);
    expect(readdirSync(home).filter(name => name.startsWith('.manifest-'))).toEqual([]);
  });

  it('rejects an oversized decoded catalog and retains its exact cache', () => {
    const original = JSON.stringify([version], null, 1) + '\n';
    writeFileSync(cache, original);
    const result = runFixture(`async (_url, options) => {
      const assert = require('node:assert/strict');
      const payload = JSON.stringify(${JSON.stringify([updatedVersion])});
      const decoded = payload.padEnd(4 * 1024 * 1024 + 1, ' ');
      const body = require('node:zlib').gzipSync(decoded);
      assert.ok(body.length < 10_000);
      const server = require('node:http').createServer((_request, response) => {
        response.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
          'Content-Length': body.length,
        });
        response.end(body);
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      server.unref();
      try {
        return await nativeFetch('http://127.0.0.1:' + server.address().port, options);
      } finally {
        server.close();
      }
    }`, ['update', '--force'], undefined, 'const nativeFetch = globalThis.fetch;');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Chromium catalog download exceeds 4 MiB');
    expect(readFileSync(cache, 'utf8')).toBe(original);
    expect(readdirSync(home).filter(name => name.startsWith('.manifest-'))).toEqual([]);
  });

  it('accepts the exact decoded byte limit and preserves UTF-8 split across chunks', () => {
    const row = { ...updatedVersion, note: 'é' };
    const result = runUpdate(`async () => {
      const payload = Buffer.from(JSON.stringify(${JSON.stringify([row])}), 'utf8');
      const bounds = 4 * 1024 * 1024;
      const split = payload.indexOf(0xc3) + 1;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(payload.subarray(0, split));
          controller.enqueue(payload.subarray(split));
          controller.enqueue(Buffer.alloc(bounds - payload.length, 32));
          controller.close();
        },
      }));
    }`, '--force');
    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual([row]);
  });

  it('does not echo invalid catalog response content in diagnostics', () => {
    const result = runUpdate(
      'async () => new Response("DO_NOT_ECHO_CATALOG_BODY")',
      '--force'
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid Chromium version manifest JSON.');
    expect(result.stderr).not.toContain('DO_NOT_ECH');
    expect(existsSync(cache)).toBe(false);
  });

  const noFetch = 'async () => { throw new Error("unexpected fetch"); }';
  const sampleManifest = (name: string, data: unknown) => `async url => {
    if (String(url) !== 'https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest/${name}.json') {
      throw new Error('unexpected manifest request');
    }
    return Response.json(${JSON.stringify(data)});
  }`;

  it('keeps native and translated catalogs distinct across repeated updates', () => {
    const native = ['update'];
    const translated = ['update', '--force'];
    expect(runFixture(sampleManifest('mac_arm', [version]), native, 'arm64').status).toBe(0);
    expect(runFixture(sampleManifest('mac', [updatedVersion]), translated, 'x64').status).toBe(0);
    expect(runFixture(noFetch, native, 'arm64').stdout).toContain('Using cached list (1 versions)');
    expect(runFixture(noFetch, native, 'x64').stdout).toContain('Using cached list (1 versions)');
    const list = ['ls', '--json'];
    expect(JSON.parse(runFixture(noFetch, list, 'arm64').stdout)).toEqual({ available: [version], installed: {} });
    expect(JSON.parse(runFixture(noFetch, list, 'x64').stdout)).toEqual({ available: [updatedVersion], installed: {} });
    const armBytes = readFileSync(join(home, 'available.mac_arm.json'), 'utf8');
    const intelBytes = readFileSync(join(home, 'available.mac.json'), 'utf8');
    expect(runFixture('async () => new Response(null, {status:503})', ['update', '--force'], 'arm64').status).toBe(1);
    expect(readFileSync(join(home, 'available.mac_arm.json'), 'utf8')).toBe(armBytes);
    expect(readFileSync(join(home, 'available.mac.json'), 'utf8')).toBe(intelBytes);
    expect(existsSync(join(home, 'available.json'))).toBe(false);
  });

  it('does not replace the current target or leave staging files when promotion fails', () => {
    const oldBytes = ' ' + JSON.stringify([version]) + '\n';
    const armPath = join(home, 'available.mac_arm.json');
    writeFileSync(armPath, oldBytes);
    const result = runFixture(sampleManifest('mac_arm', [updatedVersion]), ['update', '--force'], 'arm64', `
      const fs = require('node:fs/promises');
      const original = fs.rename;
      fs.rename = (from, to, ...args) => to === ${JSON.stringify(armPath)}
        ? Promise.reject(Object.assign(new Error('simulated rename failure'), { code: 'EPERM' }))
        : original(from, to, ...args);
    `);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('simulated rename failure');
    expect(readFileSync(armPath, 'utf8')).toBe(oldBytes);
    expect(readdirSync(home).some(name => name.startsWith('.manifest-'))).toBe(false);
  });

  it('reads a legacy-only home offline but never reuses it as a warm update cache', () => {
    const legacy = join(home, 'available.json');
    const prior = JSON.stringify([version]);
    writeFileSync(legacy, prior);
    const list = ['ls', '--json'];
    expect(JSON.parse(runFixture(noFetch, list, 'arm64').stdout)).toEqual({ available: [version], installed: {} });
    expect(runFixture('async () => new Response(null, {status:503})', ['update'], 'arm64').status).toBe(1);
    expect(JSON.parse(runFixture(noFetch, list, 'arm64').stdout)).toEqual({ available: [version], installed: {} });
    expect(runFixture(sampleManifest('mac', [updatedVersion]), ['update'], 'x64').status).toBe(0);
    expect(JSON.parse(runFixture(noFetch, list, 'arm64').stdout)).toEqual({ available: [], installed: {} });
    expect(readFileSync(legacy, 'utf8')).toBe(prior);
    expect(runFixture(sampleManifest('mac_arm', [updatedVersion]), ['update'], 'arm64').status).toBe(0);
    expect(JSON.parse(runFixture(noFetch, list, 'arm64').stdout)).toEqual({ available: [updatedVersion], installed: {} });
    expect(readFileSync(legacy, 'utf8')).toBe(prior);
  });

  it('reads legacy revisions offline but rejects the same rows as a fresh download', () => {
    const scoped = join(home, 'available.mac_arm.json');
    const legacy = { version: '93.0.4548.0', revision: '894099', channel: null };
    const original = JSON.stringify([legacy], null, 1) + '\n';
    const list = ['ls', '--json'];
    writeFileSync(scoped, original);
    const before = runFixture(noFetch, list, 'arm64');
    expect(before.status).toBe(0);
    expect(JSON.parse(before.stdout)).toEqual({ available: [legacy], installed: {} });

    const invalid = runFixture(sampleManifest('mac_arm', [legacy]), ['update', '--force'], 'arm64');
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('Invalid Chromium version manifest');
    expect(readFileSync(scoped, 'utf8')).toBe(original);
    expect(readdirSync(home).some(name => name.startsWith('.manifest-'))).toBe(false);

    const replacement = {
      version: '93.0.4548.0',
      channel: 'Canary',
      chromium_main_branch_position: 894099,
      upstreamMetadata: { marker: 'preserve me' },
    };
    const updated = runFixture(sampleManifest('mac_arm', [replacement]), ['update', '--force'], 'arm64');
    expect(updated.status).toBe(0);
    const after = runFixture(noFetch, list, 'arm64');
    expect(after.status).toBe(0);
    expect(JSON.parse(after.stdout)).toEqual({ available: [replacement], installed: {} });
  });

  it('does not substitute legacy rows for an empty or corrupt scoped catalog', () => {
    const legacy = join(home, 'available.json');
    const scoped = join(home, 'available.mac.json');
    writeFileSync(legacy, JSON.stringify([version]));
    const list = ['ls', '--json'];
    const empty = runFixture(sampleManifest('mac', []), ['update'], 'x64');
    expect(empty.status).toBe(0);
    expect(empty.stderr).toContain('No Chromium versions are available in this catalog.');
    expect(empty.stderr).not.toContain('Updated!');
    const cached = runFixture(noFetch, ['update'], 'x64');
    expect(cached.status).toBe(0);
    expect(cached.stdout).toContain('Using cached list. No Chromium versions are available in this catalog.');
    expect(JSON.parse(runFixture(noFetch, list, 'x64').stdout)).toEqual({ available: [], installed: {} });
    writeFileSync(scoped, 'not JSON');
    const corrupt = runFixture(noFetch, list, 'x64');
    expect(corrupt.status).toBe(1);
    expect(corrupt.stderr).toContain('Invalid cached Chromium catalog (available.mac.json)');
  });

});
