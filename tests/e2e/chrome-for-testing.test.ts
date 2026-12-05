import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatedChromeZipPath, verifiedChromeZipLinkTarget } from '../../src/lib/chrome-for-testing.js';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

const provider = 'chrome-for-testing';
const version = '158.0.8127.107';
const revision = '1727472';
const mac = process.platform === 'darwin' && process.arch === 'arm64';
const linux = process.platform === 'linux' && process.arch === 'x64';
const platform = mac ? 'mac-arm64' : 'linux64';
const sha256 = mac
  ? 'e4d6b2ed13ff288fc7500bb6e7398a20c173e74457f8514c0fb930811952f300'
  : '6cd5523dce2a8fe69e1578f36602afcee2ddda3d89ca8030abe25d60929353f7';
const onSupported = mac || linux ? it : it.skip;
const macBundle = 'Google Chrome for Testing.app';
const framework = 'Google Chrome for Testing Framework';
const frameworkPath = ['chrome-mac-arm64', macBundle, 'Contents', 'Frameworks', framework + '.framework'];
const cliPath = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
const catalogUrl = 'https://googlechromelabs.github.io/chrome-for-testing/' + version + '.json';
const archiveUrl = 'https://storage.googleapis.com/chrome-for-testing-public/' + version + '/' + platform + '/chrome-' + platform + '.zip';

describe('exact Chrome for Testing, offline', () => {
  let temp: string;
  let home: string;
  let destination: string;
  const externalLayout = ['providers', provider, platform, version];

  beforeEach(() => {
    temp = createTestDir();
    home = join(temp, 'home with spaces');
    destination = join(home, ...externalLayout);
    mkdirSync(home);
  });
  afterEach(() => cleanupTestDir(temp));

  function fixture() {
    const executable = mac
      ? join(destination, 'chrome-mac-arm64', macBundle, 'Contents', 'MacOS', 'Google Chrome for Testing')
      : join(destination, 'chrome-linux64', 'chrome');
    mkdirSync(dirname(executable), { recursive: true });
    const header = Buffer.alloc(20);
    if (mac) {
      header.writeUInt32LE(0xfeedfacf);
      header.writeUInt32LE(0x0100000c, 4);
      const base = join(destination, ...frameworkPath);
      const versionPath = join(base, 'Versions', version);
      for (const directory of ['Resources', 'Libraries', 'Helpers']) {
        mkdirSync(join(versionPath, directory), { recursive: true });
        symlinkSync('Versions/Current/' + directory, join(base, directory), 'dir');
      }
      writeFileSync(join(versionPath, framework), 'framework fixture, not executable');
      symlinkSync(version, join(base, 'Versions', 'Current'), 'dir');
      symlinkSync('Versions/Current/' + framework, join(base, framework), 'file');
    } else {
      header.writeUInt32BE(0x7f454c46);
      header[4] = 2;
      header[5] = 1;
      header.writeUInt16LE(0x3e, 18);
    }
    writeFileSync(executable, header, { mode: 0o500 });
    writeFileSync(join(destination, 'verified-artifact.json'), JSON.stringify({
      schemaVersion: 1, provider, version, revision, platform, sha256,
    }));
    return realpathSync(executable);
  }

  onSupported('locates only the provider path and keeps the Chromium registry untouched', () => {
    const executable = fixture();
    const installed = join(home, 'installed.json');
    const catalog = join(home, 'available.json');
    writeFileSync(installed, 'legacy-install-record; not used by this provider');
    writeFileSync(catalog, 'legacy-catalog; not used by this provider');
    const plain = runBuiltCli(['which', version, '--provider', provider], home);
    expect(plain.status).toBe(0);
    expect(plain.stderr).toBe('');
    expect(plain.stdout).toBe(executable + '\n');
    const json = runBuiltCli(['which', version, '--provider', provider, '--json'], home);
    expect(JSON.parse(json.stdout)).toEqual({
      schemaVersion: 1, provider, versionLabel: version, revision, executablePath: executable,
    });
    const repeat = runBuiltCli(['install', version, '--provider', provider, '--quiet'], home);
    expect(repeat.status).toBe(0);
    expect(readFileSync(installed, 'utf8')).toBe('legacy-install-record; not used by this provider');
    expect(readFileSync(catalog, 'utf8')).toBe('legacy-catalog; not used by this provider');
    expect(existsSync(join(home, 'installs'))).toBe(false);
  });

  onSupported('rejects unavailable selectors, missing installations, and linked installs', () => {
    for (const selector of ['latest', '158', revision]) {
      const result = runBuiltCli(['which', selector, '--provider', provider], home);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('requires exact version');
    }
    expect(runBuiltCli(['which', version, '--provider', provider], home).stderr).toContain('not installed');
    expect(readdirSync(home)).toEqual([]);
    mkdirSync(dirname(destination), { recursive: true });
    symlinkSync(temp, destination, 'dir');
    const result = runBuiltCli(['which', version, '--provider', provider], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('expected a real directory');
  });

  function runRejectedInstall(kind: 'catalog' | 'size' | 'redirect') {
    const preload = join(temp, 'offline-fetch.cjs');
    const requests = join(temp, kind + '-requests');
    writeFileSync(preload, [
      "const { appendFileSync } = require('node:fs');",
      'globalThis.fetch = async input => {',
      '  const url = String(input);',
      '  appendFileSync(' + JSON.stringify(requests) + ', url + "\\n");',
      '  if (url === ' + JSON.stringify(catalogUrl) + ') {',
      '    return Response.json(' + JSON.stringify({
        version, revision, downloads: { chrome: [{
          platform, url: kind === 'catalog' ? 'https://unexpected.example.test/artifact.zip' : archiveUrl,
        }] },
      }) + ');',
      '  }',
      '  if (url === ' + JSON.stringify(archiveUrl) + ') {',
      kind === 'redirect'
        ? '    return new Response(null, { status: 302, headers: { location: "https://unexpected.example.test/artifact.zip" } });'
        : '    return new Response(Uint8Array.from([1, 2, 3]));',
      '  }',
      '  throw new Error("Unexpected HTTP request in offline test");',
      '};',
    ].join('\n'));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:https?_proxy|all_proxy|no_proxy)$/i.test(key)
    ));
    const result = spawnSync(
      process.execPath, ['--require', preload, cliPath, 'install', version, '--provider', provider],
      { encoding: 'utf8', env: { ...env, CHVM_HOME: home, NO_COLOR: '1' }, timeout: 10_000 }
    );
    if (result.error) throw result.error;
    return { result, urls: readFileSync(requests, 'utf8').trim().split('\n') };
  }

  onSupported('fails closed on catalog mismatch, a short download, or a redirect', () => {
    for (const [kind, diagnostic] of [
      ['catalog', 'catalog did not match'],
      ['size', 'size or SHA-256 verification'],
      ['redirect', 'Refusing a redirect'],
    ] as const) {
      const { result, urls } = runRejectedInstall(kind);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(diagnostic);
      expect(urls).toEqual(kind === 'catalog' ? [catalogUrl] : [catalogUrl, archiveUrl]);
      expect(existsSync(destination)).toBe(false);
      expect(readdirSync(dirname(destination))).toEqual([]);
      expect(existsSync(join(home, 'installed.json'))).toBe(false);
    }
  });

  (mac || linux ? it.skip : it)('rejects other platforms without creating storage', () => {
    for (const command of ['install', 'which']) {
      const result = runBuiltCli([command, version, '--provider', provider], home);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('only supports Linux x64 and macOS ARM64');
    }
    expect(readdirSync(home)).toEqual([]);
  });

  it('preflights archive paths and refuses nonregular file types', () => {
    expect(validatedChromeZipPath('chrome-linux64/chrome', 0o100755, false))
      .toEqual(['chrome-linux64', 'chrome']);
    expect(validatedChromeZipPath('chrome-linux64/locales/', 0o040755, true))
      .toEqual(['chrome-linux64', 'locales']);
    for (const rejected of ['wrong-root/chrome', 'chrome-linux64//chrome', 'chrome-linux64/sub/../chrome']) {
      expect(() => validatedChromeZipPath(rejected, 0o100755, false)).toThrow('Unexpected path');
    }
    expect(() => validatedChromeZipPath('chrome-linux64/link', 0o120777, false))
      .toThrow('Unexpected path');
  });

  (mac ? it : it.skip)('rejects a changed macOS framework link even with a matching receipt', () => {
    fixture();
    const link = join(destination, ...frameworkPath, 'Resources');
    unlinkSync(link);
    symlinkSync('Versions/Current/Helpers', link, 'dir');
    const result = runBuiltCli(['which', version, '--provider', provider], home);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('framework link is invalid');
  });

  it('accepts only the exact pinned macOS framework aliases', () => {
    const resources = [...frameworkPath, 'Resources'].join('/');
    expect(validatedChromeZipPath(resources, 0o120777, false, 'mac-arm64').join('/')).toBe(resources);
    expect(verifiedChromeZipLinkTarget(resources, 'Versions/Current/Resources', 'mac-arm64'))
      .toBe('Versions/Current/Resources');
    expect(() => verifiedChromeZipLinkTarget(resources, 'Versions/Current/Helpers', 'mac-arm64'))
      .toThrow('Unexpected target');
    expect(() => validatedChromeZipPath(resources, 0o100644, false, 'mac-arm64')).toThrow('Unexpected path');
    const unknown = [...frameworkPath, 'unrecognized-link'].join('/');
    expect(() => validatedChromeZipPath(unknown, 0o120777, false, 'mac-arm64')).toThrow('Unexpected path');
  });
});
