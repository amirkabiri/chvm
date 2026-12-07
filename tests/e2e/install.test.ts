import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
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
const snapshotPrefix = mac ? 'Mac_Arm' : 'Win_x64';
const snapshotZipName = mac ? 'chrome-mac.zip' : 'chrome-win.zip';
const exactSnapshotObject = `${snapshotPrefix}/${revision}/${snapshotZipName}`;
const metadataEndpoint = 'https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o';
const mediaEndpoint = 'https://www.googleapis.com/download/storage/v1/b/chromium-browser-snapshots/o/';
const fixtureGeneration = '1735689600000000';
const marker = 'archive fixture only; never executed';
const ambiguousRegistry = '{  "legacy": {"revision":"882387","revision":"894099"} }';
type FixtureLayout = 'valid' | 'incomplete' | 'headless' | 'corrupt';
type Invocation = { cwd?: string; chvmHome?: string; noCache?: boolean; quiet?: boolean };
const executableParts = mac ? ['Contents', 'MacOS', 'Chromium'] : ['chrome.exe'];

function installArgs(selector: string, { noCache, quiet }: Invocation) {
  return ['install', selector, ...(noCache ? ['--no-cache'] : []), ...(quiet ? ['--quiet'] : [])];
}

// Independent bitwise CRC32C for the tiny ZIP fixture. GCS uses four
// big-endian bytes encoded as base64, not the ZIP entry's CRC32.
function fixtureCrc32c(bytes: Buffer): Buffer {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0x82f63b78 : 0);
    }
  }
  const digest = Buffer.alloc(4);
  digest.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return digest;
}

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

  function runInstall(
    layout: FixtureLayout,
    failures: {
      promotion?: boolean;
      cleanup?: boolean;
      receipt?: 'partial-write' | 'rename' | 'ambiguous-input';
      downloadSink?: boolean;
      archiveDeadline?: boolean;
      missingExactArchive?: boolean;
      checksumMismatch?: boolean;
      checksumUnavailable?: boolean;
    } = {},
    invocation: Invocation = {}
  ) {
    const archive = fixtureArchive(layout);
    const preload = join(temp, 'fetch-fixture.cjs');
    const objectName = failures.missingExactArchive ? exactSnapshotObject + '.backup' : exactSnapshotObject;
    const mediaLink = mediaEndpoint + encodeURIComponent(objectName) + '?generation=' + fixtureGeneration + '&alt=media';
    const checksum = fixtureCrc32c(readFileSync(archive));
    if (failures.checksumMismatch) checksum[0] ^= 1; // Keep the ZIP and its length intact.

    // This replaces fetch in the CLI child. Unexpected URLs are rejected,
    // not forwarded to a network client.
    writeFileSync(preload, `
      const fileSystem = require('node:fs');
      const { appendFileSync, readFileSync } = fileSystem;
      const metadata = ${JSON.stringify(metadataEndpoint)};
      const download = ${JSON.stringify(mediaLink)};
      const listing = ${JSON.stringify({
        kind: 'storage#objects',
        items: [{
          kind: 'storage#object',
          name: objectName,
          mediaLink,
          generation: fixtureGeneration,
          size: String(statSync(archive).size),
          ...(!failures.checksumUnavailable ? { crc32c: checksum.toString('base64') } : {}),
          updated: '2025-01-01T00:00:00.000Z',
        }],
      })};
      const fs = require('node:fs/promises');
      const { basename, dirname, join } = require('node:path');
      const failures = ${JSON.stringify(failures)};
      const receiptAttempts = ${JSON.stringify(join(temp, 'receipt-attempt.txt'))};
      let archiveDeadline;
      if (failures.archiveDeadline) {
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        archiveDeadline = new AbortController();
        AbortSignal.timeout = ms => ms === 1_800_000 ? archiveDeadline.signal : timeout(ms);
      }
      if (failures.checksumMismatch) {
        const extractAttempt = ${JSON.stringify(join(temp, 'checksum-extraction-attempt.txt'))};
        const mkdtemp = fs.mkdtemp;
        fs.mkdtemp = (prefix, ...args) => {
          if (typeof prefix === 'string' && basename(dirname(prefix)) === 'installs' &&
              basename(prefix).startsWith('.chvm-stage-')) {
            appendFileSync(extractAttempt, 'install staging');
          }
          return mkdtemp(prefix, ...args);
        };
      }
      let sinkClosed;
      if (failures.downloadSink) {
        const attempt = ${JSON.stringify(join(temp, 'download-sink-attempt.txt'))};
        let finishSink;
        sinkClosed = new Promise(resolve => { finishSink = resolve; });
        const createWriteStream = fileSystem.createWriteStream;
        fileSystem.createWriteStream = (path, ...args) => {
          if (typeof path === 'string' && basename(path) === 'browser.zip' &&
              basename(dirname(path)).startsWith('.chvm-stage-') &&
              basename(dirname(dirname(path))) === 'tmp') {
            appendFileSync(attempt, 'browser.zip');
            const sink = createWriteStream(join(dirname(path), 'injected-missing-download-parent', 'browser.zip'), ...args);
            sink.once('close', finishSink);
            return sink;
          }
          return createWriteStream(path, ...args);
        };
      }
      if (failures.promotion || failures.receipt === 'rename' || failures.receipt === 'ambiguous-input') {
        const rename = fs.rename;
        fs.rename = async (from, to) => {
          if (failures.promotion && basename(dirname(to)) === 'installs') {
            throw Object.assign(new Error('Injected staging rename error'), { code: 'EXDEV' });
          }
          if (failures.receipt === 'rename' && basename(to) === 'installed.json') {
            appendFileSync(receiptAttempts, 'rename');
            throw Object.assign(new Error('Injected receipt rename error'), { code: 'EACCES' });
          }
          await rename(from, to);
          if (failures.receipt === 'ambiguous-input' && basename(dirname(to)) === 'installs') {
            fileSystem.writeFileSync(${JSON.stringify(registry)}, ${JSON.stringify(ambiguousRegistry)});
            appendFileSync(receiptAttempts, 'ambiguous-input');
          }
        };
      }
      if (failures.cleanup) {
        const rm = fs.rm;
        fs.rm = async (path, options) => {
          if (basename(path).startsWith('.chvm-stage-')) throw new Error('Injected cleanup error');
          return rm(path, options);
        };
      }
      if (failures.receipt === 'partial-write') {
        const open = fs.open;
        fs.open = async (path, ...args) => {
          const handle = await open(path, ...args);
          if (basename(path).startsWith('.installed.json-')) {
            const write = handle.writeFile.bind(handle);
            handle.writeFile = async () => {
              await write('{"interrupted":', 'utf8');
              appendFileSync(receiptAttempts, 'partial-write');
              throw Object.assign(new Error('Injected partial receipt write'), { code: 'ENOSPC' });
            };
          }
          return handle;
        };
      }
      globalThis.fetch = async (input, options) => {
        const url = new URL(input);
        appendFileSync(${JSON.stringify(requests)}, url.origin + url.pathname + '\\n');
        if (url.origin + url.pathname === metadata &&
            url.searchParams.get('prefix') === ${JSON.stringify(snapshotPrefix + '/' + revision + '/')}) {
          return Response.json(listing);
        }
        if (url.href === download) {
          const bytes = readFileSync(${JSON.stringify(archive)});
          let body = bytes;
          if (archiveDeadline) {
            require('node:assert/strict').equal(options.signal, archiveDeadline.signal);
            let timer;
            body = new ReadableStream({
              start(controller) {
                controller.enqueue(bytes.subarray(0, 3));
                timer = setImmediate(() => archiveDeadline.abort(
                  new DOMException('private fixture reason', 'TimeoutError')
                ));
              },
              cancel() { clearImmediate(timer); },
            });
          }
          if (sinkClosed) {
            let canceled = false;
            let guard;
            body = new ReadableStream({
              // Reproduce an asynchronous destination failure before any input bytes arrive.
              async pull(controller) {
                const missedHook = new Promise((_, reject) => {
                  // A ref'ed timer prevents a silent success if the fixture misses the stream.
                  guard = setTimeout(() => reject(new Error('Download sink injection did not open')), 3_000);
                });
                try {
                  await Promise.race([sinkClosed, missedHook]);
                  if (!canceled) {
                    controller.enqueue(bytes);
                    controller.close();
                  }
                } finally {
                  clearTimeout(guard);
                }
              },
              cancel() {
                canceled = true;
                clearTimeout(guard);
              },
            });
          }
          return new Response(body, { headers: { 'content-length': String(bytes.length) } });
        }
        throw new Error('Unexpected request in offline install test');
      };
    `);

    return runWithPreload(preload, installArgs(version, invocation), invocation);
  }

  function runWithPreload(preload: string, args: string[], invocation: Invocation = {}) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:https?_proxy|all_proxy|no_proxy)$/i.test(key)
    ));
    const result = spawnSync(
      process.execPath,
      ['--require', preload, cliPath, ...args],
      {
        encoding: 'utf8',
        cwd: invocation.cwd,
        env: { ...env, CHVM_HOME: invocation.chvmHome ?? home, NO_COLOR: '1' },
        timeout: 10_000,
      }
    );
    if (result.error) throw result.error;
    return result;
  }

  function runOfflineCli(args: string[], invocation: Invocation = {}) {
    const preload = join(temp, 'deny-fetch.cjs');
    writeFileSync(preload, `
      const { appendFileSync } = require('node:fs');
      globalThis.fetch = async () => {
        appendFileSync(${JSON.stringify(requests)}, 'unexpected request\\n');
        throw new Error('Unexpected network access in offline install test');
      };
    `);
    return runWithPreload(preload, args, invocation);
  }

  function runOfflineReuse(selector: string, invocation: Invocation = {}) {
    return runOfflineCli(installArgs(selector, invocation), invocation);
  }

  it('runs on the expected CI host when configured', () => {
    expect(host).toBe(process.env.CHVM_INSTALL_EXPECT_HOST ?? host);
  });

  it('describes --no-cache without promising to replace an existing installation', () => {
    const result = runBuiltCli(['install', '--help'], home);
    expect(result.status).toBe(0);
    const help = result.stdout.replace(/\s+/g, ' ');
    expect(help).toContain('--no-cache');
    expect(help).toContain('Require a fresh Chromium snapshot install');
    expect(help).toContain('will not replace an existing install');
    expect(help).not.toContain('Skip cache and download fresh');
  });

  it.each(['headers', 'body'])(
    'leaves no install or held lock when snapshot metadata times out in %s',
    phase => {
      const original = '{  "older": {"revision":"1048383"} }';
      writeFileSync(registry, original);
      const preload = join(temp, 'metadata-deadline.cjs');
      writeFileSync(preload, `
        const assert = require('node:assert/strict');
        const { appendFileSync } = require('node:fs');
        const realFetch = globalThis.fetch;
        const deadline = new AbortController();
        AbortSignal.timeout = ms => {
          assert.equal(ms, 30_000);
          return deadline.signal;
        };
        if (${!nativeInstall}) {
          Object.defineProperty(process, 'platform', { value: 'darwin' });
          Object.defineProperty(process, 'arch', { value: 'arm64' });
        }
        globalThis.fetch = async (input, options) => {
          const url = new URL(input);
          appendFileSync(${JSON.stringify(requests)}, url.origin + url.pathname + '\\n');
          assert.equal(url.origin + url.pathname, ${JSON.stringify(metadataEndpoint)});
          assert.equal(url.searchParams.get('prefix'), ${JSON.stringify(
            (windows ? 'Win_x64' : 'Mac_Arm') + '/' + revision + '/'
          )});
          assert.equal(options.signal, deadline.signal);
          const expire = () => deadline.abort(new DOMException('fixture deadline', 'TimeoutError'));
          const server = require('node:http').createServer((_request, response) => {
            if (${JSON.stringify(phase)} === 'headers') expire();
            else {
              response.writeHead(200, {'Content-Type': 'application/json'});
              response.write('{"items":[');
            }
          });
          await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
          server.unref();
          try {
            const response = await realFetch('http://127.0.0.1:' + server.address().port, options);
            assert.equal(${JSON.stringify(phase)}, 'body');
            setImmediate(expire);
            return response;
          } finally {
            server.close();
          }
        };
      `);
      const result = runWithPreload(preload, installArgs(version, { quiet: true }));
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Chromium snapshot metadata request timed out after 30 seconds.');
      expect(result.stderr).not.toContain('fixture deadline');
      expect(readFileSync(registry, 'utf8')).toBe(original);
      expect(readFileSync(requests, 'utf8').trim().split(/\r?\n/)).toEqual([metadataEndpoint]);
      expect(readdirSync(join(home, 'installs'))).toEqual([]);
      expect(readdirSync(join(home, 'tmp'))).toEqual([]);
      expect(existsSync(join(home, 'chvm.lock.lock'))).toBe(false);
    }
  );

  (nativeInstall ? it : it.skip).each([version, revision])(
    'reuses direct managed cache %s by default but refuses replacement with --no-cache',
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

      const noCache = runOfflineCli(['install', key, '--no-cache']);
      expect(noCache.status).toBe(1);
      expect(noCache.stderr).toContain('--no-cache will not replace an existing Chromium snapshot');
      expect(noCache.stderr).toContain('fresh CHVM_HOME');
      expect(noCache.stderr).toContain('chvm update');
      expect(noCache.stdout).not.toContain('already installed');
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
    for (const options of [[], ['--no-cache']]) {
      const result = runOfflineCli(['install', version, ...options]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('records a different revision; refusing to replace it');
      expect(existsSync(requests)).toBe(false);
      expect(readFileSync(registry, 'utf8')).toBe(stored);
    }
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

  it('refuses an oversized installed registry across ordinary commands without changing it', () => {
    const original = '{}'.padEnd(8 * 1024 * 1024 + 1, ' ');
    writeFileSync(registry, original);
    for (const args of [['install', version, '--quiet'], ['which', version], ['open', version], ['ls', '--json'], ['uninstall', version]]) {
      const result = runBuiltCli(args, home);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/installed\.json.*exceeds 8 MiB/);
      expect(existsSync(finalPath)).toBe(false);
      const profiles = join(home, 'profiles');
      expect(existsSync(profiles) ? readdirSync(profiles) : []).toEqual([]);
      expect(existsSync(join(home, 'chvm.lock.lock'))).toBe(false);
    }
    expect(readFileSync(registry, 'utf8')).toBe(original);
  });

  (nativeInstall ? it : it.skip)('does not promote a staged install when its new receipt would exceed the byte limit', () => {
    const overhead = Buffer.byteLength(JSON.stringify({ legacy: '' }), 'utf8');
    const original = JSON.stringify({ legacy: 'x'.repeat(8 * 1024 * 1024 - overhead) });
    writeFileSync(registry, original);
    const result = runInstall('valid', {}, { quiet: true });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/installed\.json.*exceeds 8 MiB/);
    expect(readFileSync(requests, 'utf8').trim().split('\n')).toEqual([
      metadataEndpoint,
      mediaEndpoint + encodeURIComponent(exactSnapshotObject),
    ]);
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(join(home, 'chvm.lock.lock'))).toBe(false);
    expect(readdirSync(join(home, 'installs'))).toEqual([]);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    expect(readFileSync(registry, 'utf8')).toBe(original);
  });

  (nativeInstall ? it : it.skip)('installs a staged full-browser layout that which can locate', () => {
    const oldArchive = join(home, 'tmp', `chrome-${revision}.zip`);
    mkdirSync(dirname(oldArchive));
    writeFileSync(oldArchive, 'unrelated local file');
    const result = runInstall('valid');
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`Installed ${version}`);
    expect(readFileSync(requests, 'utf8').trim().split('\n')).toEqual([
      metadataEndpoint,
      mediaEndpoint + encodeURIComponent(exactSnapshotObject),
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
    expect(readdirSync(join(home, 'installs'))).toEqual([mac ? `${version}.app` : version]);
    expect(readdirSync(join(home, 'tmp'))).toEqual([`chrome-${revision}.zip`]);
    expect(readFileSync(oldArchive, 'utf8')).toBe('unrelated local file');
  });

  (nativeInstall ? it : it.skip)('installs a CRC32C-verified snapshot silently with --quiet', () => {
    const catalog = join(home, 'available.json');
    const catalogBefore = readFileSync(catalog, 'utf8');
    const result = runInstall('valid', {}, { quiet: true });
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr })
      .toEqual({ status: 0, stdout: '', stderr: '' });
    expect(readFileSync(requests, 'utf8').trim().split('\n')).toEqual([
      metadataEndpoint,
      mediaEndpoint + encodeURIComponent(exactSnapshotObject),
    ]);
    expect(JSON.parse(readFileSync(registry, 'utf8'))[version]).toMatchObject({ revision, path: finalPath });
    expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
    expect(readFileSync(catalog, 'utf8')).toBe(catalogBefore);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip)('reuses a verified installed snapshot silently with --quiet', () => {
    const installed = runInstall('valid');
    expect(installed.status).toBe(0);
    expect(installed.stderr).toContain(`Installed ${version}`);
    const catalog = join(home, 'available.json');
    const catalogBefore = readFileSync(catalog, 'utf8');
    const receiptBefore = readFileSync(registry, 'utf8');
    const requestsBefore = readFileSync(requests, 'utf8');

    const result = runOfflineReuse(version, { quiet: true });
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr })
      .toEqual({ status: 0, stdout: '', stderr: '' });
    expect(readFileSync(registry, 'utf8')).toBe(receiptBefore);
    expect(readFileSync(catalog, 'utf8')).toBe(catalogBefore);
    expect(readFileSync(requests, 'utf8')).toBe(requestsBefore);
    expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
  });

  (nativeInstall ? it : it.skip)('keeps CRC32C errors and unavailable warnings visible with --quiet', () => {
    const failed = runInstall('valid', { checksumMismatch: true }, { quiet: true });
    expect({ status: failed.status, stdout: failed.stdout, stderr: failed.stderr.trim() }).toEqual({
      status: 1,
      stdout: '',
      stderr: 'Error: Chromium snapshot archive CRC32C did not match metadata.',
    });
    expect(existsSync(registry)).toBe(false);
    expect(existsSync(finalPath)).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);

    const fallback = runInstall('valid', { checksumUnavailable: true }, { quiet: true });
    expect({ status: fallback.status, stdout: fallback.stdout, stderr: fallback.stderr.trim() }).toEqual({
      status: 0,
      stdout: '',
      stderr: 'Chromium snapshot archive length verified; CRC32C was unavailable.',
    });
    expect(JSON.parse(readFileSync(registry, 'utf8'))[version]).toMatchObject({ revision, path: finalPath });
    expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
  });

  (nativeInstall ? it : it.skip)('downloads a fresh snapshot with --no-cache when none is installed', () => {
    const oldArchive = join(home, 'tmp', `chrome-${revision}.zip`);
    mkdirSync(dirname(oldArchive));
    writeFileSync(oldArchive, 'unrelated local file');
    const result = runInstall('valid', {}, { noCache: true });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`Installed ${version}`);
    expect(readFileSync(requests, 'utf8').trim().split('\n')).toEqual([
      metadataEndpoint,
      mediaEndpoint + encodeURIComponent(exactSnapshotObject),
    ]);
    expect(JSON.parse(readFileSync(registry, 'utf8'))[version]).toMatchObject({ revision, path: finalPath });
    expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
    expect(readFileSync(oldArchive, 'utf8')).toBe('unrelated local file');
  });

  (nativeInstall ? it : it.skip)('locates and reuses an install from another cwd when CHVM_HOME was relative', () => {
    const installCwd = realpathSync.native(temp);
    const otherCwd = join(temp, 'different working directory');
    mkdirSync(otherCwd);
    const relativeHome = relative(installCwd, realpathSync.native(home));
    const installed = runInstall('valid', {}, { cwd: installCwd, chvmHome: relativeHome });
    expect(installed.status).toBe(0);

    const absolutePath = realpathSync.native(finalPath);
    const executable = join(absolutePath, ...executableParts);
    const stored = readFileSync(registry, 'utf8');
    const initialRequests = readFileSync(requests, 'utf8');
    expect(JSON.parse(stored)[version]).toMatchObject({ revision, path: absolutePath });
    expect(installed.stderr).toContain(absolutePath);

    const invocation = { cwd: otherCwd, chvmHome: realpathSync.native(home) };
    const which = runOfflineCli(['which', version], invocation);
    expect(which.status).toBe(0);
    expect(which.stdout.trimEnd()).toBe(realpathSync.native(executable));
    const reused = runOfflineReuse(version, invocation);
    expect(reused.status).toBe(0);
    expect(reused.stdout).toContain('already installed');
    expect(readFileSync(registry, 'utf8')).toBe(stored);
    expect(readFileSync(requests, 'utf8')).toBe(initialRequests);
    expect(readFileSync(executable, 'utf8')).toBe(marker);
  });

  (nativeInstall ? it : it.skip)('accepts an explicit home alias with direct managed children', () => {
    const original = home;
    const alias = join(temp, 'home alias');
    symlinkSync(original, alias, windows ? 'junction' : 'dir');
    home = alias;
    const result = runInstall('valid');
    expect(result.status).toBe(0);
    const executable = join(finalPath, ...executableParts);
    expect(readFileSync(executable, 'utf8')).toBe(marker);
    const which = runBuiltCli(['which', version], alias);
    expect(which.status).toBe(0);
    expect(which.stdout.trimEnd()).toBe(realpathSync.native(executable));
    expect(readdirSync(join(original, 'tmp'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip).each(['installs', 'tmp'])(
    'refuses non-direct %s even when its fixture target is a readable directory',
    name => {
      const detached = join(temp, 'separate storage');
      mkdirSync(detached);
      writeFileSync(join(detached, 'note.txt'), marker);
      symlinkSync(detached, join(home, name), windows ? 'junction' : 'dir');

      const result = runOfflineReuse(version);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Chromium snapshot ${name} directory must be a direct managed directory`);
      expect(existsSync(requests)).toBe(false);
      expect(existsSync(registry)).toBe(false);
      expect(readdirSync(detached)).toEqual(['note.txt']);
      expect(readFileSync(join(detached, 'note.txt'), 'utf8')).toBe(marker);
    }
  );

  (nativeInstall ? it : it.skip)('does not download a sibling when the exact snapshot archive is absent', () => {
    const result = runInstall('valid', { missingExactArchive: true });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('No exact Chromium snapshot archive');
    expect(readFileSync(requests, 'utf8').trim().split('\n')).toEqual([metadataEndpoint]);
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    expect(readdirSync(join(home, 'installs'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip)('keeps existing receipts and can retry after an archive deadline', () => {
    const priorKey = '108.0.5359.0';
    const priorBundle = join(home, 'installs', mac ? priorKey + '.app' : priorKey);
    const priorExecutable = join(priorBundle, ...executableParts);
    mkdirSync(dirname(priorExecutable), { recursive: true });
    writeFileSync(priorExecutable, marker, { mode: 0o755 });
    const prior = { revision: '1048383', path: priorBundle };
    const original = JSON.stringify({ [priorKey]: prior }, null, 2);
    writeFileSync(registry, original);
    const result = runInstall('valid', { archiveDeadline: true });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Chromium snapshot archive download timed out after 30 minutes.');
    expect(result.stderr).not.toContain('private fixture reason');
    expect(readFileSync(registry, 'utf8')).toBe(original);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    expect(readdirSync(join(home, 'installs'))).toEqual([basename(priorBundle)]);
    expect(readFileSync(priorExecutable, 'utf8')).toBe(marker);
    expect(existsSync(join(home, 'chvm.lock.lock'))).toBe(false);

    const retried = runInstall('valid');
    expect(retried.status).toBe(0);
    expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toMatchObject({
      [priorKey]: prior,
      [version]: { revision, path: finalPath },
    });
  });

  (nativeInstall ? it : it.skip)('rejects a same-length CRC32C mismatch before extraction and can retry', () => {
    const result = runInstall('valid', { checksumMismatch: true });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Chromium snapshot archive CRC32C did not match metadata');
    expect(readFileSync(requests, 'utf8').trim().split('\n')).toEqual([
      metadataEndpoint,
      mediaEndpoint + encodeURIComponent(exactSnapshotObject),
    ]);
    expect(existsSync(join(temp, 'checksum-extraction-attempt.txt'))).toBe(false);
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    expect(readdirSync(join(home, 'installs'))).toEqual([]);

    const retried = runInstall('valid');
    expect(retried.status).toBe(0);
    expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
    expect(JSON.parse(readFileSync(registry, 'utf8'))[version]).toMatchObject({ revision, path: finalPath });
  });

  (nativeInstall ? it : it.skip)('rejects an incomplete archive without promoting it or recording it', () => {
    const result = runInstall('incomplete');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Installation verification failed');
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    expect(readdirSync(join(home, 'installs'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip)('cleans up the download and staging directory after extraction fails', () => {
    const result = runInstall('corrupt');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Failed to extract zip');
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    expect(readdirSync(join(home, 'installs'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip)('cleans up and allows retry when the download destination cannot open', () => {
    const catalog = join(home, 'available.json');
    const catalogBefore = readFileSync(catalog, 'utf8');
    const result = runInstall('valid', { downloadSink: true });
    const attempt = join(temp, 'download-sink-attempt.txt');
    expect({
      injection: existsSync(attempt) ? readFileSync(attempt, 'utf8') : 'not reached',
      status: result.status,
      stderr: result.stderr,
    }).toMatchObject({
      injection: 'browser.zip',
      status: 1,
      stderr: expect.stringContaining('Error: ENOENT'),
    });
    expect(result.signal).toBeNull();
    expect(result.stderr).toContain('injected-missing-download-parent');
    expect(result.stderr).not.toContain("Unhandled 'error' event");
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    expect(readdirSync(join(home, 'installs'))).toEqual([]);
    expect(existsSync(join(home, 'chvm.lock.lock'))).toBe(false);
    expect(readFileSync(catalog, 'utf8')).toBe(catalogBefore);

    const retried = runInstall('valid');
    expect(retried.status).toBe(0);
    expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
    expect(JSON.parse(readFileSync(registry, 'utf8'))[version]).toMatchObject({ revision, path: finalPath });
  });

  (nativeInstall ? it : it.skip)('keeps ambiguous registry bytes observed after promotion', () => {
    const result = runInstall('valid', { receipt: 'ambiguous-input' });
    expect(readFileSync(join(temp, 'receipt-attempt.txt'), 'utf8')).toBe('ambiguous-input');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('its receipt could not be saved');
    expect(readFileSync(registry, 'utf8')).toBe(ambiguousRegistry);
    expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
    expect(readdirSync(join(home, 'installs'))).toEqual([basename(finalPath)]);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip)('does not copy into the final name if promotion fails', () => {
    const result = runInstall('valid', { promotion: true });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Injected staging rename error');
    expect(existsSync(registry)).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    expect(readdirSync(join(home, 'installs'))).toEqual([]);
  });

  (nativeInstall ? it : it.skip)('reports cleanup trouble without losing a successful receipt', () => {
    const result = runInstall('valid', { cleanup: true });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('Could not remove a temporary Chromium snapshot directory');
    expect(result.stderr).not.toContain('Injected cleanup error');
    expect(JSON.parse(readFileSync(registry, 'utf8'))[version]).toMatchObject({ revision, path: finalPath });
    expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
  });

  (nativeInstall ? it : it.skip)('reports corrupt archive rather than masking it with a cleanup error', () => {
    const result = runInstall('corrupt', { cleanup: true });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Could not remove a temporary Chromium snapshot directory');
    expect(result.stderr).toContain('Failed to extract zip');
    expect(result.stderr).not.toContain('Injected cleanup error');
    expect(existsSync(finalPath)).toBe(false);
    expect(existsSync(registry)).toBe(false);
  });

  (nativeInstall ? it : it.skip).each(['partial-write', 'rename'] as const)(
    'preserves prior receipts and explains recovery after a receipt %s failure',
    receipt => {
      const priorKey = '137.0.0.1';
      const priorBundle = join(home, 'installs', mac ? priorKey + '.app' : priorKey);
      const priorExecutable = join(priorBundle, ...executableParts);
      mkdirSync(dirname(priorExecutable), { recursive: true });
      writeFileSync(priorExecutable, 'previous inert browser', { mode: 0o755 });
      const original = '  ' + JSON.stringify({
        [priorKey]: { revision: '1460000', path: priorBundle, installedAt: '2025-10-01T00:00:00Z', size: 22 },
      }) + '\n';
      writeFileSync(registry, original);

      const result = runInstall('valid', { receipt });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Check installed.json and move the unrecorded directory aside');
      expect(readFileSync(join(temp, 'receipt-attempt.txt'), 'utf8')).toBe(receipt);
      expect(readFileSync(registry, 'utf8')).toBe(original);
      expect(readdirSync(home).filter(file => file.startsWith('.installed.json-'))).toEqual([]);
      expect(readFileSync(priorExecutable, 'utf8')).toBe('previous inert browser');
      expect(readFileSync(join(finalPath, ...executableParts), 'utf8')).toBe(marker);
    }
  );

  (nativeInstall ? it : it.skip)('keeps a previous directory intact when the registry has no matching entry', () => {
    const previousExecutable = join(finalPath, ...executableParts);
    mkdirSync(dirname(previousExecutable), { recursive: true });
    writeFileSync(previousExecutable, 'prior install', { mode: 0o755 });
    const priorRegistry = JSON.stringify({ '137.0.0.1': { revision: '1460000', path: join(home, 'installs', 'other') } });
    writeFileSync(registry, priorRegistry);

    const result = runOfflineReuse(version);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('destination already exists without a matching receipt');
    expect(existsSync(requests)).toBe(false);
    expect(readFileSync(previousExecutable, 'utf8')).toBe('prior install');
    expect(readFileSync(registry, 'utf8')).toBe(priorRegistry);
    expect(readdirSync(finalPath)).toEqual(mac ? ['Contents'] : ['chrome.exe']);
    expect(existsSync(join(home, 'tmp'))).toBe(false);
  });

  (nativeInstall ? it : it.skip)('refuses a file at the selected destination before requesting metadata', () => {
    mkdirSync(dirname(finalPath));
    writeFileSync(finalPath, marker);
    const result = runOfflineReuse(version);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('destination already exists without a matching receipt');
    expect(existsSync(requests)).toBe(false);
    expect(existsSync(registry)).toBe(false);
    expect(readFileSync(finalPath, 'utf8')).toBe(marker);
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
