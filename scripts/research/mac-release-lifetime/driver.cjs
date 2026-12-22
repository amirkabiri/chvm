const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { once } = require('node:events');

const expected = '__EXPECTED_FIXTURE_HELPER_SHA256__';
const deadlineMs = 45;
function exactFixtureFile(path) {
  const sb = lstatSync(path);
  if (!sb.isFile() || sb.nlink !== 1 || (sb.mode & 0o6022) !== 0 ||
      !(sb.mode & 0o111) || realpathSync(path) !== path) return false;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const held = fstatSync(fd);
    return held.dev === sb.dev && held.ino === sb.ino && held.size > 0 && held.size <= 524288 &&
      createHash('sha256').update(readFileSync(fd)).digest('hex') === expected;
  } finally { closeSync(fd); }
}

exports.complete = async (privateManifest, home, status) => {
  if (privateManifest !== true || process.env.CHVM_PRIVATE_MAC_LIFETIME_FIXTURE !== '1' ||
      process.platform !== 'darwin' || process.arch !== 'arm64') return;
  let timer, child;
  const stop = () => {
    try { child?.kill('SIGKILL'); } catch { /* already gone */ }
  };
  try {
    // This fixture runs in a disposable owner-only install. Hash checking an
    // open fd is not a general held-image identity guarantee for spawn(path).
    const helper = join(realpathSync(__dirname), 'chvm-diagnostics-macos-arm64');
    if (!exactFixtureFile(helper)) return;
    timer = setTimeout(stop, deadlineMs);
    child = spawn(helper, ['write-lifetime-v2', resolve(home)], {
      cwd: '/', env: {}, detached: false, shell: false,
      stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
    });
    child.stdin.on('error', stop);
    child.stdout.on('error', stop);
    child.stdout.on('data', stop);
    child.stdio[3].on('error', stop);
    // close still follows spawn failure. No SIGINT/SIGTERM handler here, and
    // no Promise.race which could release the still-live writer.
    const closed = new Promise(done => {
      child.once('error', stop);
      child.once('close', done);
    });
    child.stdin.end(status === 0 ? '1\tupdate\tok\t0\n' : '1\tupdate\tcommand-failed\t0\n');
    await closed;
  } catch {
    stop();
    if (child?.exitCode === null && child?.signalCode === null) await once(child, 'close').catch(() => {});
  } finally {
    clearTimeout(timer);
    child?.stdio[3]?.destroy();
  }
};
