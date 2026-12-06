import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { getManifestTarget } from '../../src/lib/chromium-catalog-target.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

const host = `${process.platform}/${process.arch}`;
const observedCiManifests: Partial<Record<string, string>> = {
  'darwin/arm64': 'mac_arm',
  'win32/x64': 'win_x64',
  'linux/x64': 'linux_x64',
};
const platformManifest = observedCiManifests[host];
const fixture = [{
  version: '138.0.7204.185',
  channel: 'Stable',
  chromium_main_branch_position: 1465706,
}];

describe(`platform behavior (bundled CLI, offline, host ${host})`, () => {
  let home: string;
  let requests: string;

  beforeEach(() => {
    home = createTestDir('chvm platform ');
    requests = join(home, 'requests.jsonl');
    const preload = join(home, 'fetch-fixture.cjs');
    const portablePreload = preload.replace(/\\/g, '/');
    const expectedManifest = platformManifest
      ? 'https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest/' +
        platformManifest + '.json'
      : null;

    writeFileSync(preload, `
      const { appendFileSync } = require('node:fs');
      globalThis.fetch = async input => {
        const url = String(input);
        appendFileSync(${JSON.stringify(requests)}, JSON.stringify(url) + '\\n');
        if (url !== ${JSON.stringify(expectedManifest)}) {
          throw new Error('Unexpected request in offline platform test');
        }
        return Response.json(${JSON.stringify(fixture)});
      };
    `);
    // The bundled CLI helper inherits these values; its fetch cannot reach a
    // remote service even if the command unexpectedly attempts a request.
    jest.replaceProperty(process, 'env', {
      ...process.env,
      no_proxy: '*',
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        '--require=' + JSON.stringify(portablePreload),
      ].filter(Boolean).join(' '),
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    cleanupTestDir(home);
  });

  it('exposes help and cached listing without fetching on the observed host', () => {
    const help = runBuiltCli(['--help'], home);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('Usage: chvm');

    writeFileSync(join(home, 'available.json'), JSON.stringify(fixture));
    const list = runBuiltCli(['ls', '--json'], home);
    expect(list.status).toBe(0);
    expect(list.stderr).toBe('');
    expect(JSON.parse(list.stdout)).toEqual({ available: fixture, installed: {} });
    expect(existsSync(requests)).toBe(false);
  });

  (platformManifest ? it : it.skip)('refreshes the platform-specific catalog, including catalog-only Linux', () => {
    const update = runBuiltCli(['update', '--force'], home);
    expect(update.status).toBe(0);
    const requestUrls = readFileSync(requests, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    expect(requestUrls).toEqual([
      'https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest/' +
        platformManifest + '.json',
    ]);
    expect(JSON.parse(readFileSync(join(home, `available.${platformManifest}.json`), 'utf8'))).toEqual(fixture);
  });
});

it('keeps catalog targets distinct from managed browser install support', () => {
  expect(getManifestTarget('darwin', 'x64')).toBe('mac');
  expect(getManifestTarget('darwin', 'arm64')).toBe('mac_arm');
  expect(getManifestTarget('linux', 'arm')).toBe('linux_arm');
  expect(getManifestTarget('linux', 'arm64')).toBe('linux_arm');
  expect(getManifestTarget('win32', 'arm64')).toBe('win_arm64');
  expect(getManifestTarget('win32', 'ia32')).toBe('win32');
  expect(getManifestTarget('freebsd', 'x64')).toBeUndefined();
});
