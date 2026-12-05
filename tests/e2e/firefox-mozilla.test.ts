import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

const cli = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
const provider = 'firefox-mozilla';
const version = '140.0esr';
const archive = 'https://archive.mozilla.org/pub/firefox/releases/140.0esr/linux-x86_64/en-US/firefox-140.0esr.tar.xz';
const supported = process.platform === 'linux' && process.arch === 'x64' && process.getuid?.() !== 0;

describe('chvm Mozilla Firefox preview (bundled CLI, offline)', () => {
  let temp: string;
  let home: string;
  let requests: string;

  beforeEach(() => {
    temp = createTestDir();
    home = join(temp, 'Firefox preview with spaces');
    requests = join(temp, 'requests.txt');
  });
  afterEach(() => cleanupTestDir(temp));

  function offlineInstall(mode: 'wrong-digest' | 'redirect') {
    const preload = join(temp, 'mozilla-fixture.cjs');
    const reply = mode === 'redirect'
      ? "return new Response(null, { status: 302, headers: { location: 'https://example.invalid/other' } });"
      : "let left = 74826668; const data = new Uint8Array(1024 * 1024); " +
        "return new Response(new ReadableStream({ pull(controller) { " +
        "if (left <= 0) { controller.close(); return; } " +
        "const n = Math.min(left, data.length); controller.enqueue(data.subarray(0, n)); left -= n;" +
        "} }));";
    writeFileSync(preload, [
      "const { appendFileSync } = require('node:fs');",
      'globalThis.fetch = async input => {',
      '  const url = new URL(input).href;',
      '  appendFileSync(' + JSON.stringify(requests) + ", url + '\\n');",
      '  if (url !== ' + JSON.stringify(archive) + ") throw new Error('Unexpected network request');",
      reply,
      '};',
    ].join('\n'));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:https?_proxy|all_proxy|no_proxy)$/i.test(key)
    ));
    const result = spawnSync(process.execPath, ['--require', preload, cli, 'install', version, '--provider', provider], {
      encoding: 'utf8', env: { ...env, CHVM_HOME: home, NO_COLOR: '1' }, timeout: 15_000,
    });
    if (result.error) throw result.error;
    return result;
  }

  (supported ? it : it.skip)('rejects a wrong checksum even at the exact expected size; leaves legacy state intact', () => {
    mkdirSync(home);
    const legacy = join(home, 'installed.json');
    writeFileSync(legacy, '{"legacyFixture":true}\n');
    const result = offlineInstall('wrong-digest');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('pinned size or SHA-256 verification');
    expect(readFileSync(requests, 'utf8').trim()).toBe(archive);
    expect(readFileSync(legacy, 'utf8')).toBe('{"legacyFixture":true}\n');
    expect(readdirSync(join(home, 'providers', provider, 'linux64'))).toEqual([]);
    const which = runBuiltCli(['which', version, '--provider', provider], home);
    expect(which.status).toBe(1);
    expect(which.stdout).toBe('');
  });

  (supported ? it : it.skip)('refuses redirects without attempting another download', () => {
    const result = offlineInstall('redirect');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Refusing a redirect for a pinned HTTP request');
    expect(readFileSync(requests, 'utf8').trim()).toBe(archive);
    expect(readdirSync(join(home, 'providers', provider, 'linux64'))).toEqual([]);
  });

  (supported ? it : it.skip)('rejects linked provider storage before any network activity', () => {
    mkdirSync(home);
    const elsewhere = join(temp, 'outside-provider-storage');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, 'providers'), 'dir');
    const result = offlineInstall('wrong-digest');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unsafe Mozilla Firefox storage directory');
    expect(existsSync(requests)).toBe(false);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  (supported ? it : it.skip)('rejects shared writable storage before touching the network', () => {
    mkdirSync(home);
    chmodSync(home, 0o777);
    const result = offlineInstall('wrong-digest');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unsafe Mozilla Firefox storage directory');
    expect(existsSync(requests)).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  });

  it('never resolves latest or touches storage for a non-exact selector', () => {
    const result = runBuiltCli(['install', 'latest', '--provider', provider], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/exact version 140\.0esr|only supports Linux x64/);
    expect(existsSync(home)).toBe(false);
  });
});
