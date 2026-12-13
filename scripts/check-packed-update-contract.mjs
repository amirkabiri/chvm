import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function installMocks() {
  const assert = require('node:assert/strict');
  const { EventEmitter } = require('node:events');
  const fs = require('node:fs');
  const fsPromises = require('node:fs/promises');
  const { join, dirname, basename } = require('node:path');
  const { env } = process;
  const trace = (category, event) => fs.appendFileSync(env.UPDATE_CONTRACT_TRACE,
    `${JSON.stringify(event ? { category, event } : { category })}\n`);
  const deny = () => {
    trace('unexpected-network');
    throw new Error('Unexpected network access in packed update test');
  };
  require('node:net').Socket.prototype.connect = deny;
  require('node:tls').connect = deny;
  require('node:http').request = deny;
  require('node:https').request = (url, options, callback) => {
    // SDK auth query parameters do not change the destination.
    if (url.origin + url.pathname !== env.UPDATE_CONTRACT_SENTRY ||
        url.username || url.password || url.hash || options.method !== 'POST') return deny();
    const request = new EventEmitter();
    request.end = body => {
      const lines = Buffer.from(body).toString('utf8').trimEnd().split('\n');
      assert.equal(lines.length, 3);
      assert.equal(JSON.parse(lines[1]).type, 'event');
      const value = JSON.parse(lines[2]);
      // Verify the payload has no absolute path, fixture URL, or failure text.
      assert.ok(!JSON.stringify(value).includes(env.CHVM_HOME));
      assert.ok(!JSON.stringify(value).includes('update-contract-unknown-option'));
      assert.ok(!JSON.stringify(value).includes('fixture rename failed'));
      assert.ok(!JSON.stringify(value).includes('raw.githubusercontent.com'));
      trace('report', { tags: value.tags, exception: value.exception?.values?.[0]?.value });
      setImmediate(() => {
        if (env.UPDATE_CONTRACT_REPORT_FAIL === '1') {
          trace('report-rejected');
          request.emit('error', new Error('fixture Sentry transport failed'));
        } else {
          const response = new EventEmitter();
          response.statusCode = 200;
          response.resume = () => setImmediate(() => { trace('report-accepted'); response.emit('end'); });
          callback(response);
        }
      });
    };
    return request;
  };
  globalThis.fetch = async (url, options) => {
    if (url !== `https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest/${env.UPDATE_CONTRACT_TARGET}.json`) return deny();
    assert.equal(options.headers.get('Cache-Control'), 'no-cache');
    trace('catalog');
    if (env.UPDATE_CONTRACT_CASE === 'http') return new Response(null, { status: 503 });
    assert.ok(['refresh', 'rename'].includes(env.UPDATE_CONTRACT_CASE));
    return Response.json(JSON.parse(env.UPDATE_CONTRACT_NEW_CATALOG));
  };
  const rename = fsPromises.rename;
  fsPromises.rename = (from, to) => {
    if (env.UPDATE_CONTRACT_CASE === 'rename' && to === env.UPDATE_CONTRACT_CACHE) {
      assert.ok(basename(dirname(from)).startsWith('.manifest-'));
      assert.equal(fs.readFileSync(from, 'utf8'),
        JSON.stringify(JSON.parse(env.UPDATE_CONTRACT_NEW_CATALOG), null, 2));
      trace('staged-before-rename');
      return Promise.reject(Object.assign(new Error('fixture rename failed'), { code: 'EPERM' }));
    }
    return rename(from, to);
  };
  require('node:module').syncBuiltinESMExports();
  process.once('exit', () => {
    // This is an existing lock-cleanup observer from the bundled dependency.
    // Do not add any signal listeners to the CLI fixture itself.
    const lockSignalListeners = process.listenerCount('SIGINT') > 0 &&
      process.listenerCount('SIGTERM') > 0;
    trace('exit', { lockSignalListeners });
  });
}

const baseCatalog = [{ version: '143.0.7499.0', channel: 'Canary', chromium_main_branch_position: 1531425 }];
const updatedCatalog = [{ version: '144.0.7500.0', channel: 'Stable', chromium_main_branch_position: 1531500 }];
const oldBytes = ' ' + JSON.stringify(baseCatalog) + '\n';
const refreshedBytes = JSON.stringify(updatedCatalog, null, 2);
const errorReport = operation => ({
  category: 'report', event: { tags: { operation }, exception: 'chvm command failed' },
});

export function checkPackedUpdateContract(installed, scratch) {
  const { platform, arch } = process;
  const target = ({
    'linux/x64': 'linux_x64', 'darwin/arm64': 'mac_arm',
    'darwin/x64': 'mac', 'win32/x64': 'win_x64',
  })[`${platform}/${arch}`];
  assert.ok(target, 'The update contract needs an explicit CI catalog target.');
  const bin = join(installed, 'dist', 'cli.cjs');
  // Use the packed client configuration rather than a second account/project
  // literal. This route is always mocked; every other request is denied.
  const ingress = [...new Set(readFileSync(bin, 'utf8').match(
    /https:\/\/[a-f0-9]{32}@o\d+\.ingest\.[a-z]+\.sentry\.io\/\d+/g
  ))];
  assert.equal(ingress.length, 1, 'Expected one Sentry DSN in the packed client');
  const dsn = new URL(ingress[0]);
  const envelope = new URL(`/api${dsn.pathname}/envelope/`, dsn.origin).href;
  const root = join(scratch, 'packed update contract');
  mkdirSync(root);
  const preload = join(root, 'preload.cjs');
  writeFileSync(preload, `(${installMocks.toString()})();\n`);
  const noLines = [];

  function run(label, args, { optIn = false, failReport = false, mode = '', bytes = oldBytes,
    categories = noLines, stdout = '', stderr = '', status = 0, readHelp = false } = {}) {
    const home = join(root, label);
    mkdirSync(home);
    const cache = join(home, `available.${target}.json`);
    writeFileSync(cache, oldBytes);
    // Update does not take the command lock. The fixture protects a lock left
    // by another command and checks that no new lock or staging file remains.
    const externalLock = join(home, 'chvm.lock.lock');
    mkdirSync(externalLock);
    writeFileSync(join(externalLock, 'owner'), 'synthetic-existing-lock');
    const trace = join(root, label + '.jsonl');
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^(node_options|force_color|no_color|http_proxy|https_proxy|all_proxy|no_proxy|chvm_)/i.test(key)) {
        delete env[key];
      }
    }
    const result = spawnSync(process.execPath,
      ['--require', preload, bin, ...args], {
        encoding: 'utf8',
        cwd: home,
        timeout: 10_000,
        windowsHide: true,
        env: { ...env, CHVM_HOME: home, CHVM_DISABLE_UPDATE_CHECK: '1',
          CHVM_ERROR_REPORTING: optIn ? '1' : '0', NO_COLOR: '1',
          UPDATE_CONTRACT_TRACE: trace, UPDATE_CONTRACT_CASE: mode,
          UPDATE_CONTRACT_TARGET: target, UPDATE_CONTRACT_CACHE: cache,
          UPDATE_CONTRACT_NEW_CATALOG: JSON.stringify(updatedCatalog),
          UPDATE_CONTRACT_REPORT_FAIL: failReport ? '1' : '0', UPDATE_CONTRACT_SENTRY: envelope,
          NO_PROXY: '*', CI: 'true', TERM: 'xterm-256color',
        },
      });
    assert.ifError(result.error);
    assert.equal(result.signal, null, label);
    assert.equal(result.status, status, label);
    const clean = line => line.replaceAll('\r\n', '\n');
    if (readHelp) {
      assert.match(clean(result.stdout), /^Usage: chvm update \[options\]\n/);
    } else {
      assert.equal(clean(result.stdout), stdout, label);
    }
    assert.equal(clean(result.stderr), stderr, label);
    assert.equal(readFileSync(cache, 'utf8'), bytes, label);
    assert.deepEqual(readdirSync(externalLock), ['owner'], label);
    assert.equal(readFileSync(join(externalLock, 'owner'), 'utf8'), 'synthetic-existing-lock', label);
    for (const file of readdirSync(home, { recursive: true }).map(String)) {
      const leaf = file.split(/[\\/]/).at(-1);
      assert.ok(file === 'chvm.lock.lock' ||
        (!leaf.startsWith('.manifest-') && !leaf.endsWith('.lock') && !leaf.endsWith('.pending')),
        `${label} left a new lock or pending file`);
    }
    const observed = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : [];
    const exit = observed.pop();
    assert.equal(exit?.category, 'exit', label);
    // The POSIX runners verify that the existing lock-cleanup listeners remain
    // registered. Windows checks exit and lock isolation, not listener parity.
    if (platform !== 'win32') assert.equal(exit.event?.lockSignalListeners, true, label);
    assert.deepEqual(observed, categories, label);
    return clean(result.stdout);
  }

  run('warm', ['update'], {
    stdout: 'Using cached list (1 versions). Use --force to refresh.\n',
  });
  run('refresh', ['update', '--force'], {
    mode: 'refresh', optIn: true, bytes: refreshedBytes, categories: [{ category: 'catalog' }],
    stderr: '- Fetching available Chromium versions...\n✔ Updated! 1 versions available.\n',
  });
  const refreshFailure = {
    mode: 'http', status: 1,
    stderr: '- Fetching available Chromium versions...\n✖ Failed to update: HTTP 503\nError: HTTP 503\n',
  };
  run('http-off', ['update', '--force'], {
    ...refreshFailure, categories: [{ category: 'catalog' }],
  });
  run('http-send', ['update', '--force'], {
    ...refreshFailure, optIn: true,
    categories: [{ category: 'catalog' }, errorReport('update'), { category: 'report-accepted' }],
  });
  run('rename-report-fails', ['update', '--force'], {
    mode: 'rename', optIn: true, failReport: true, status: 1,
    categories: [{ category: 'catalog' }, { category: 'staged-before-rename' },
      errorReport('update'), { category: 'report-rejected' }],
    stderr: '- Fetching available Chromium versions...\n✖ Failed to update: fixture rename failed\nError: fixture rename failed\n',
  });

  const help = run('help-off', ['update', '--help'], { readHelp: true });
  assert.equal(run('help-on', ['update', '--help'], { optIn: true, readHelp: true }), help);
  for (const optIn of [false, true]) {
    run(optIn ? 'argument-on' : 'argument-off', ['update', '--update-contract-unknown-option'], {
      optIn, status: 1, stderr: "error: unknown option '--update-contract-unknown-option'\n",
      categories: optIn ? [errorReport('arguments'), { category: 'report-accepted' }] : noLines,
    });
  }
  console.log(`Verified exact packed update completion contract on ${platform}/${arch} (9 cases, no network)`);
}
