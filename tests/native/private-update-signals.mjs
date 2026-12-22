import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const preload = function () {
  const assert = require('node:assert/strict');
  const { spawn } = require('node:child_process');
  const { existsSync } = require('node:fs');
  const { join } = require('node:path');
  const { performance } = require('node:perf_hooks');
  const { env } = process;
  process.channel.unref();
  const deny = () => { process.send({ kind: 'network-blocked' }); throw new Error('Network denied in signal proof'); };
  require('node:net').Socket.prototype.connect = deny;
  require('node:tls').connect = deny;
  require('node:http').request = deny;
  require('node:https').request = deny;
  globalThis.fetch = async url => {
    if (url !== 'https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest/mac_arm.json') return deny();
    return new Response(null, { status: 503 });
  };
  const signals = ['SIGINT', 'SIGTERM'];
  const mode = env.CHVM_SIGNAL_PROOF_MODE;
  const home = env.CHVM_HOME;
  const held = () => existsSync(join(home, 'chvm.lock.lock'));
  const send = (kind, data = {}) => process.send({ kind, ...data });
  let release;
  let foreignCount = 0;
  if (mode.startsWith('foreign')) {
    // Public-interface counterexample: a persistent host listener has its own
    // behavior. It is never removed, altered, or assumed to belong to chvm.
    process.on('SIGTERM', () => send('foreign-signal', { ordinal: ++foreignCount, locked: held() }));
    process.on('message', async message => {
      if (message === 'fixture-stop' && release) {
        await release();
        process.exit(78); // sentinel after the live-process assertions
      }
    });
  }

  globalThis.__chvmPrivateSignalProof = async (ok, acquire) => {
    if (mode === 'ordinary') return;
    const before = signals.map(signal => process.listeners(signal));
    const foreign = mode.startsWith('foreign');
    assert.deepEqual(before.map(n => n.length), [1, foreign ? 2 : 1]);
    release = await acquire(home);
    assert.ok(held());
    const watchdog = setTimeout(() => {
      send('deadline');
      // Harness failure only; production contains no such handler.
      process.exit(70);
    }, 2500);

    if (mode.endsWith('control')) {
      send('armed', { ok, locked: held() });
      // Native signal handling owns this exit; fallback watchdog is ref'd.
      await new Promise(() => {});
      return;
    }

    const normal = mode === 'normal';
    const child = spawn(normal ? '/usr/bin/true' : '/bin/sleep', normal ? [] : ['2'], {
      detached: false,
      stdio: 'ignore',
    });
    let first;
    let started;
    const own = new Map(signals.map(signal => [signal, () => {
      if (first) return;
      first = signal;
      started = performance.now();
      send('interrupt', { signal, locked: held() });
      assert.ok(child.kill('SIGKILL'));
    }]));
    const closed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    if (!normal) {
      for (const [signal, listener] of own) process.on(signal, listener);
      await new Promise(resolve => child.once('spawn', resolve));
      send('armed', { ok, locked: held(), pid: child.pid });
    }
    const result = await closed;
    if (!normal) {
      for (const [signal, listener] of own) process.removeListener(signal, listener);
    }
    // Compare exact callback references/order before and after the proof.
    assert.deepEqual(signals.map(signal => process.listeners(signal)), before);
    if (normal) {
      clearTimeout(watchdog);
      assert.deepEqual(result, { code: 0, signal: null });
      await release();
      send('normal-joined', { ok, locked: held() });
      return;
    }
    assert.deepEqual(result, { code: null, signal: 'SIGKILL' });
    assert.ok(first && held());
    send('interrupt-joined', { signal: first, locked: held(), ms: performance.now() - started });
    // Re-deliver only after reaping and after restoring the preexisting
    // listener set. Do not manually invoke or replace dependency callbacks.
    process.kill(process.pid, first);
    await new Promise(() => {});
  };
};
const [npmCli, pnpm, expectedSha] = process.argv.slice(2);
const env = { ...process.env, NO_COLOR: '1', TERM: 'xterm-256color', CHVM_BUILD_SENTRY_MAPS: '0' };
delete env.NODE_OPTIONS;
delete env.FORCE_COLOR;
const sh = (file, args, opts = {}) => execFileSync(file, args, { encoding: 'utf8', timeout: 60_000, env, ...opts });
const git = (...args) => sh('git', args).trim();
assert.equal(process.platform + '/' + process.arch, 'darwin/arm64');
assert.ok(Number(sh('/usr/bin/sw_vers', ['-productVersion']).split('.')[0]) >= 26);
assert.equal(git('rev-parse', 'HEAD'), expectedSha);
assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
const root = mkdtempSync(join(tmpdir(), 'chvm-private-signal-'));
const hook = join(root, 'preload.cjs');
writeFileSync(hook, '(' + preload.toString() + ')();\n');
const sourcePath = 'src/cli.ts';
const original = readFileSync(sourcePath, 'utf8');
assert.equal(sh('git', ['show', expectedSha + ':' + sourcePath]), original);
const selector = 'registerUpdateCommand(program, async result => {\n';
assert.equal(original.split(selector).length, 2);
const replacement = selector +
  '  const probe = (globalThis as typeof globalThis & { __chvmPrivateSignalProof?: (ok: boolean, acquire: typeof acquireLock) => Promise<void> }).__chvmPrivateSignalProof;\n' +
  '  if (probe) await probe(result.ok, acquireLock);\n';
const patched = original.replace(selector, replacement).replace(
  "import chalk from 'chalk';", "import chalk from 'chalk';\nimport { acquireLock } from './lib/lock.js';");
const sha = (file, algorithm) => createHash(algorithm).update(readFileSync(file)).digest(algorithm === 'sha512' ? 'base64' : 'hex');
const fixtureText = JSON.stringify([{ version: '143.0.7499.0', channel: 'Canary', chromium_main_branch_position: 1531425 }]);
function build(label, probe) {
  const output = join(root, label);
  mkdirSync(output);
  if (probe) writeFileSync(sourcePath, patched);
  try {
    sh(pnpm, ['build']);
    const result = JSON.parse(sh(process.execPath, [npmCli, 'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', output]))[0];
    const file = join(output, result.filename);
    assert.equal('sha512-' + sha(file, 'sha512'), result.integrity);
    const files = result.files.map(f => f.path).sort();
    assert.ok(files.every(f => ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'dist/cli.cjs'].includes(f)));
    assert.ok(files.includes('dist/cli.cjs'));
    sh(process.execPath, [npmCli, 'install', '--prefix', output, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', file]);
    const bin = join(output, 'node_modules', 'chvm', 'dist', 'cli.cjs');
    assert.equal(sha(bin, 'sha256'), sha('dist/cli.cjs', 'sha256'));
    console.log(JSON.stringify({ label, integrity: result.integrity, bin: sha(bin, 'sha256') }));
    return bin;
  } finally {
    if (probe) writeFileSync(sourcePath, original);
  }
}

let sequence = 0;
async function run(bin, mode, { failure = false, signum } = {}) {
  const home = join(root, 'home-' + sequence++);
  mkdirSync(home, { mode: 0o700 });
  const cache = join(home, 'available.mac_arm.json');
  const lock = join(home, 'chvm.lock.lock');
  writeFileSync(cache, fixtureText);
  let inertPid;
  let stdout = '';
  let stderr = '';
  let wrapperFault;
  const events = [];
  const child = spawn(process.execPath, ['--require', hook, bin, 'update', ...(failure ? ['--force'] : [])], {
    env: { ...env, CHVM_HOME: home, CHVM_SIGNAL_PROOF_MODE: mode, CHVM_ERROR_REPORTING: '0',
      CHVM_DISABLE_UPDATE_CHECK: '1', CI: 'true' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stdout.setEncoding('utf8').on('data', part => { stdout += part; });
  child.stderr.setEncoding('utf8').on('data', part => { stderr += part; });
  child.on('message', event => {
    events.push(event);
    try {
      if (event.kind === 'armed') {
        assert.ok(signum && event.locked && existsSync(lock));
        if (event.pid !== undefined) inertPid = event.pid;
        assert.ok(child.kill(signum));
      }
    } catch (error) {
      wrapperFault = error;
      child.kill('SIGKILL');
    }
  });
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const foreign = mode.startsWith('foreign');
  if (foreign) {
    const wanted = mode === 'foreign-control' ? 1 : 2;
    const deadline = Date.now() + 1600;
    while (Date.now() < deadline && events.filter(e => e.kind === 'foreign-signal').length < wanted && child.exitCode === null && child.signalCode === null) {
      await delay(5);
    }
    // A bounded observation after the foreign callback: lock and CLI survive.
    await delay(50);
    if (child.connected) child.send('fixture-stop');
  }
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  const status = await finished;
  clearTimeout(timer);
  if (wrapperFault) throw wrapperFault;
  assert.equal(readFileSync(cache, 'utf8'), fixtureText);
  assert.ok(!existsSync(lock), JSON.stringify({ mode, events, status, stderr }));
  assert.ok(!events.some(e => ['deadline', 'network-blocked'].includes(e.kind)), JSON.stringify({mode, events, status}));
  if (inertPid) assert.throws(() => process.kill(inertPid, 0), { code: 'ESRCH' });
  return { events, status, stdout, stderr };
}

try {
  const base = build('ordinary', false);
  const probe = build('private-probe', true);
  const clean = ({ status, stdout, stderr }) => ({ status, stdout, stderr });
  for (const failure of [false, true]) {
    const baseline = await run(base, 'ordinary', { failure });
    const joined = await run(probe, 'normal', { failure });
    assert.deepEqual(clean(joined), clean(baseline));
    assert.deepEqual(joined.status, { code: failure ? 1 : 0, signal: null });
    assert.deepEqual(joined.events, [{ kind: 'normal-joined', ok: !failure, locked: false }]);
  }
  const measured = [];
  for (const signum of ['SIGINT', 'SIGTERM']) {
    for (const failure of [false, true]) {
      const baseSignal = await run(probe, 'control', { failure, signum });
      const joinedSignal = await run(probe, 'joined', { failure, signum });
      assert.deepEqual(clean(joinedSignal), clean(baseSignal));
      assert.deepEqual(joinedSignal.status, { code: null, signal: signum });
      assert.deepEqual(baseSignal.events, [{ kind: 'armed', ok: !failure, locked: true }]);
      assert.deepEqual(joinedSignal.events.map(e => e.kind), ['armed', 'interrupt', 'interrupt-joined']);
      const reaped = joinedSignal.events.at(-1);
      assert.ok(reaped.locked);
      assert.ok(reaped.ms >= 0 && reaped.ms < 1000);
      measured.push({ signal: signum, completion: failure ? 'failure' : 'success', reapMs: +reaped.ms.toFixed(2) });
    }
  }
  const foreignControl = await run(probe, 'foreign-control', { signum: 'SIGTERM' });
  const foreignJoined = await run(probe, 'foreign-joined', { signum: 'SIGTERM' });
  for (const [caseResult, count] of [[foreignControl, 1], [foreignJoined, 2]]) {
    const calls = caseResult.events.filter(e => e.kind === 'foreign-signal');
    assert.deepEqual(calls.map(c => c.ordinal), Array.from({ length: count }, (_, i) => i + 1));
    assert.ok(calls.every(c => c.locked));
    assert.deepEqual(caseResult.status, { code: 78, signal: null });
  }
  console.log(JSON.stringify({
    measured, foreignHandlerControl: 1, foreignHandlerJoined: 2,
    existingLockRemovedByBundleOnDefaultSignal: true, ordinarySuccessAndFailureMatch: true,
  }));
} finally {
  rmSync(root, { recursive: true, force: true });
}
