import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

const cliPath = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));
const host = `${process.platform}/${process.arch}`;
const mac = host === 'darwin/arm64';
const windows = host === 'win32/x64';
const nativeInstall = mac || windows;
const version = '138.0.7204.185';
const revision = '1465706';
const marker = 'archive fixture only; never executed';
type FixtureLayout = 'valid' | 'incomplete' | 'headless' | 'corrupt';
const executableParts = mac ? ['Contents', 'MacOS', 'Chromium'] : ['chrome.exe'];

describe(`chvm install (bundled CLI, offline, host ${host})`, () => {
  let temp: string;
  let home: string;
  let finalPath: string;
  let registry: string;
  let requests: string;

  beforeEach(() => {
    temp = createTestDir();
    home = join(temp, 'install home');
    mkdirSync(home);
    finalPath = join(home, 'installs', mac ? `${version}.app` : version);
    registry = join(home, 'installed.json');
    requests = join(temp, 'requests.txt');
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version, chromium_main_branch_position: Number(revision), channel: 'Stable' },
    ]));
  });

  afterEach(() => cleanupTestDir(temp));

  function fixtureArchive(layout: FixtureLayout) {
    const archive = join(temp, 'archive.zip');
    if (layout === 'corrupt') {
      writeFileSync(archive, 'not a ZIP file');
      return archive;
    }
    const zip = new AdmZip();
    if (mac) {
      const directory = 'chrome-mac/Chromium.app/Contents/MacOS/';
      zip.addFile(directory, Buffer.alloc(0));
      if (layout === 'valid') {
        zip.addFile(directory + 'Chromium', Buffer.from(marker), '', 0o644);
        zip.addFile(directory + 'data.fixture', Buffer.from(marker), '', 0o644);
      }
    } else if (layout === 'valid' || layout === 'headless') {
      const executable = layout === 'valid' ? 'chrome.exe' : 'chrome-headless-shell.exe';
      zip.addFile('chrome-win/' + executable, Buffer.from(marker));
    } else {
      zip.addFile('chrome-win/README.fixture', Buffer.from(marker));
    }
    zip.writeZip(archive);
    return archive;
  }

  function runInstall(layout: FixtureLayout) {
    const archive = fixtureArchive(layout);
    const preload = join(temp, 'fetch-fixture.cjs');
    const prefix = mac ? 'Mac_Arm' : 'Win_x64';
    const zipName = mac ? 'chrome-mac.zip' : 'chrome-win.zip';

    // This replaces fetch in the CLI child. Unexpected URLs are rejected,
    // not forwarded to a network client.
    writeFileSync(preload, `
      const { appendFileSync, readFileSync } = require('node:fs');
      const metadata = 'https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o';
      const download = 'https://archive.example.test/' + ${JSON.stringify(zipName)};
      globalThis.fetch = async input => {
        const url = new URL(input);
        appendFileSync(${JSON.stringify(requests)}, url.origin + url.pathname + '\\n');
        if (url.origin + url.pathname === metadata &&
            url.searchParams.get('prefix') === ${JSON.stringify(prefix + '/' + revision + '/')}) {
          return Response.json({ items: [{ name: ${JSON.stringify(zipName)}, mediaLink: download }] });
        }
        if (url.href === download) {
          const bytes = readFileSync(${JSON.stringify(archive)});
          return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
        }
        throw new Error('Unexpected request in offline install test');
      };
    `);

    return runWithPreload(preload, version);
  }

  function runWithPreload(preload: string, selector: string) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:https?_proxy|all_proxy|no_proxy)$/i.test(key)
    ));
    const result = spawnSync(
      process.execPath,
      ['--require', preload, cliPath, 'install', selector],
      {
        encoding: 'utf8',
        env: { ...env, CHVM_HOME: home, NO_COLOR: '1' },
        timeout: 10_000,
      }
    );
    if (result.error) throw result.error;
    return result;
  }

  function runOfflineReuse(selector: string) {
    const preload = join(temp, 'deny-fetch.cjs');
    writeFileSync(preload, `
      const { appendFileSync } = require('node:fs');
      globalThis.fetch = async () => {
        appendFileSync(${JSON.stringify(requests)}, 'unexpected request\\n');
        throw new Error('Unexpected network access in install cache test');
      };
    `);
    return runWithPreload(preload, selector);
  }

  it('runs on the expected CI host when configured', () => {
    expect(host).toBe(process.env.CHVM_INSTALL_EXPECT_HOST ?? host);
  });

  (nativeInstall ? it : it.skip).each([version, revision])(
    'reuses direct managed cache %s without requesting a download',
    key => {
      if (key === revision) {
        writeFileSync(join(home, 'available.json'), JSON.stringify([
          { version: '', chromium_main_branch_position: Number(revision), channel: 'Stable' },
        ]));
      }
      const path = join(home, 'installs', mac ? `${key}.app` : key);
      const executable = windows && key === revision
        ? join(path, 'chrome-win', 'chrome.exe')
        : join(path, ...executableParts);
      mkdirSync(dirname(executable), { recursive: true });
      writeFileSync(executable, marker, { mode: 0o755 });
      const stored = JSON.stringify({ [key]: { revision, path } });
      writeFileSync(registry, stored);

      const result = runOfflineReuse(key);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('already installed');
      expect(existsSync(requests)).toBe(false);
      expect(readFileSync(registry, 'utf8')).toBe(stored);
      expect(readFileSync(executable, 'utf8')).toBe(marker);
    }
  );

  (nativeInstall ? it : it.skip)('refuses stale cache without downloading or changing its receipt', () => {
    const stored = JSON.stringify({ [version]: { revision, path: finalPath } });
    writeFileSync(registry, stored);
    const result = runOfflineReuse(version);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('installed Chromium directory is missing or unreadable');
    expect(result.stdout).not.toContain('already installed');
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(requests)).toBe(false);
    expect(readFileSync(registry, 'utf8')).toBe(stored);
  });

  (nativeInstall ? it : it.skip)('does not reuse a different inert installation for the selected label', () => {
    const sibling = join(home, 'installs', mac ? '137.0.0.1.app' : '137.0.0.1');
    const executable = join(sibling, ...executableParts);
    mkdirSync(dirname(executable), { recursive: true });
    writeFileSync(executable, marker, { mode: 0o755 });
    const stored = JSON.stringify({ [version]: { revision, path: sibling } });
    writeFileSync(registry, stored);
    const result = runOfflineReuse(version);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('not match its selected label');
    expect(result.stdout).not.toContain('already installed');
    expect(existsSync(requests)).toBe(false);
    expect(readFileSync(registry, 'utf8')).toBe(stored);
    expect(readFileSync(executable, 'utf8')).toBe(marker);
  });

  it('keeps the different-revision error ahead of cache filesystem checks', () => {
    const stored = JSON.stringify({ [version]: { revision: '1460000', path: finalPath } });
    writeFileSync(registry, stored);
    const result = runOfflineReuse(version);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('records a different revision; refusing to replace it');
    expect(existsSync(requests)).toBe(false);
    expect(readFileSync(registry, 'utf8')).toBe(stored);
  });

  it('refuses an ambiguous cache identity before downloading', () => {
    const stored = '{"' + version + '":{"revision":"' + revision + '","Revision":"1460000"}}';
    writeFileSync(registry, stored);
    const result = runOfflineReuse(version);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Ambiguous installed Chromium registry identity');
    expect(existsSync(requests)).toBe(false);
    expect(readFileSync(registry, 'utf8')).toBe(stored);
  });

  it('refuses a catalog label outside the supported layout before downloading', () => {
    writeFileSync(join(home, 'available.json'), JSON.stringify([
      { version: 'named-label', chromium_main_branch_position: Number(revision), channel: 'Stable' },
    ]));
    const result = runOfflineReuse(revision);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('catalog does not name a valid snapshot installation');
    expect(result.stdout).not.toContain('named-label');
    expect(existsSync(requests)).toBe(false);
    expect(existsSync(registry)).toBe(false);
  });

  (nativeInstall ? it : it.skip)('installs a staged full-browser layout that which can locate', () => {
    const result = runInstall('valid');
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`Installed ${version}`);
    expect(readFileSync(requests, 'utf8').trim().split('\n')).toEqual([
      'https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o',
      `https://archive.example.test/${mac ? 'chrome-mac.zip' : 'chrome-win.zip'}`,
    ]);
    const executable = join(finalPath, ...executableParts);
    expect(readFileSync(executable, 'utf8')).toBe(marker);
    if (mac) {
      expect(statSync(executable).mode & 0o777).toBe(0o744);
      expect(statSync(join(dirname(executable), 'data.fixture')).mode & 0o777).toBe(0o644);
    }
    expect(JSON.parse(readFileSync(registry, 'utf8'))[version]).toMatchObject({
      revision,
      path: finalPath,
    });
    const which = runBuiltCli(['which', version], home);
    expect(which.status).toBe(0);
    expect(which.stdout.trimEnd()).toBe(realpathSync.native(executable));
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip)('rejects an incomplete archive without promoting it or recording it', () => {
    const result = runInstall('incomplete');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Installation verification failed');
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip)('cleans up the download and staging directory after extraction fails', () => {
    const result = runInstall('corrupt');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Failed to extract zip');
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip)('keeps a previous directory intact when the registry has no matching entry', () => {
    const previousExecutable = join(finalPath, ...executableParts);
    mkdirSync(dirname(previousExecutable), { recursive: true });
    writeFileSync(previousExecutable, 'prior install', { mode: 0o755 });
    const priorRegistry = JSON.stringify({ '137.0.0.1': { revision: '1460000', path: join(home, 'installs', 'other') } });
    writeFileSync(registry, priorRegistry);

    const result = runInstall('incomplete');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Installation verification failed');
    expect(readFileSync(previousExecutable, 'utf8')).toBe('prior install');
    expect(readFileSync(registry, 'utf8')).toBe(priorRegistry);
    expect(readdirSync(finalPath)).toEqual(mac ? ['Contents'] : ['chrome.exe']);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
  });

  (windows ? it : it.skip)('does not register a headless-only archive as a full browser', () => {
    const result = runInstall('headless');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Installation verification failed');
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
  });

  (nativeInstall ? it.skip : it)('rejects an unsupported host before requesting metadata', () => {
    const result = runInstall('valid');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Unsupported platform: ${process.platform} ${process.arch}`);
    expect(existsSync(requests)).toBe(false);
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
  });
});
