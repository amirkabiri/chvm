// Native Windows fixture only. Never starts a Chromium executable.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile, rename, unlink, rmdir, readdir, symlink, truncate, stat, link } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.GITHUB_REPOSITORY, 'amirkabiri/chvm');
const home = process.env.CHVM_M70_FIXTURE_HOME;
const helper = process.env.CHVM_M70_NATIVE_EXE;
const root = dirname(home);
const fixture = basename(root);
assert.match(fixture, /^chvm-m70-handle-[0-9a-f]{32}$/);
assert.equal(basename(home), 'browser home');
assert.equal(dirname(root).toLowerCase(), process.env.CHVM_M70_STOCK_LOCAL.toLowerCase());
const profiles = join(home, 'profiles');
const app = join(home, 'installs', '70.0.3538.0');
const companion = join(app, 'chrome.dll');
const parked = join(root, 'fixture companion parked');
const relocated = join(root, 'fixture locales parked');
const locales = join(app, 'locales');
const alias = join(root, 'fixture companion hardlink');
const extra = join(app, 'fixture extra file');
const ownSaved = join(root, 'fixture owned profiles parked');
const moved = join(root, 'fixture competing rename');

const call = (mode, name = fixture) => exec(helper, [mode, name], { windowsHide: true, timeout: 20_000, maxBuffer: 16_384 });
const refuse = (expression, name = fixture) => assert.rejects(call('--check', name), error =>
  error.code === 1 && expression.test(error.stderr));
const empty = async () => assert.deepEqual(await readdir(profiles), []);
const original = await readFile(companion);
const originalHash = createHash('sha256').update(original).digest('hex');
assert.equal(originalHash, '771a3ec25fb292699ad23ff5317b720cff7dafc35abb51523acca6c6dc29dc2e');

const record = stdout => {
  assert.match(stdout, /^verified-runtime=74-files-3-directories-314696605-bytes$/m);
  assert.match(stdout, /^fresh-profile=deleted$/m);
  const timings = ['path','hash','profile'].map(stage => Number(new RegExp('^' + stage + '-ms=([0-9.eE+-]+)$','m').exec(stdout)?.[1]));
  assert.ok(timings.every(x => Number.isFinite(x) && x > 0), 'Expected separate native path/profile/hash timings.');
  return timings;
};
const samples = [];
// First verify ordinary inherited stock LocalAppData without repairing any permissions.
for (let n = 0; n < 5; n++) {
  samples.push(record((await call('--check')).stdout));
  await empty();
}
const summarize = values => {
  const sorted = [...values].sort((a,b) => a - b);
  return { medianMs: sorted[2], maxMs: sorted[4] };
};
console.log(JSON.stringify({
  samples: 5,
  label: 'post-install warm stock Windows runner; not a cold-cache or whole-command claim',
  nativePath: summarize(samples.map(x => x[0])),
  wholeRuntimeHash: summarize(samples.map(x => x[1])),
  freshProfile: summarize(samples.map(x => x[2])),
}));

const guestProof = await call('--guest');
record(guestProof.stdout);
assert.match(guestProof.stdout, /^second-user-access=read-and-mutation-refused$/m);
await empty();

await rename(profiles, ownSaved);
try {
  assert.match((await call('--seed-foreign')).stdout, /^foreign-grant-control=created-exclusively$/m);
  await refuse(/foreign runtime or profile grant/);
} finally {
  await rmdir(profiles).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await rename(ownSaved, profiles);
}
await empty();

await link(companion, alias);
try { await refuse(/reject multiply-linked record/); }
finally { await unlink(alias); }
await empty();

await rename(locales, relocated);
try {
  await symlink(relocated, locales, 'junction');
  try { await refuse(/reject reparse object/); }
  finally { await rmdir(locales); }
} finally { await rename(relocated, locales); }
await empty();

await rename(companion, parked);
try {
  await writeFile(companion, 'NOT EXECUTABLE: inert same-length fixture only', { flag: 'wx' });
  await truncate(companion, original.length);
  await refuse(/runtime bytes did not match/);
} finally { await unlink(companion); await rename(parked, companion); }
await empty();

await writeFile(extra, '', { flag: 'wx' });
try {
  await refuse(/unexpected exact-runtime entry/);
  await refuse(/disposable owner-run AMD64 fixture only/, fixture + 'a'.repeat(60));
} finally { await unlink(extra); }
await empty();

// Probe actual simultaneous replacement while #395-style no-delete-share handles
// are live. This intentionally does not imply a claim across a later process spawn.
const child = spawn(helper, ['--hold', fixture], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
const finished = once(child, 'close');
const holding = new Promise((resolve, reject) => {
  let output = '';
  child.stdout.on('data', bytes => {
    output += bytes.toString('utf8');
    if (output.length > 16_384) reject(new Error('Held fixture excess output'));
    if (/^holding-fresh-profile\r?$/m.test(output)) resolve();
  });
  finished.then(() => reject(new Error('Qualified hold did not reach its barrier')), reject);
});
let deadline;
try {
  await Promise.race([holding, new Promise((_, reject) => { deadline = setTimeout(() =>
    reject(new Error('Qualified hold exceeded 20 seconds')), 20_000); })]);
  assert.equal((await readdir(profiles)).length, 1, 'One native test profile must exist during the hold.');
  for (const path of [companion, app]) {
    await assert.rejects(rename(path, moved), error => ['EPERM','EACCES','EBUSY'].includes(error.code));
    assert.ok(await stat(path));
    await assert.rejects(stat(moved), {code:'ENOENT'});
  }
  // Do not permit the child to run its normal cleanup. Kernel delete-on-close
  // should leave no profile when the known test process is terminated.
  assert.ok(child.kill());
} finally {
  clearTimeout(deadline);
  if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill();
  await finished;
}
await empty();
record((await call('--check')).stdout);
await empty();
console.log('Native M70 non-launch qualification: exact stock path and inventory, known second-user refusal, foreign mutation grant, redirect/hardlink, changed companion, held rename refusal, caps and forced-stop cleanup verified.');
