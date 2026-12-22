const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { join } = require('node:path');

const { env } = process;
const name = file => join(env.FIXTURE_HOME, file);
const write = (file, value) =>
  fs.writeFileSync(name(file), value, { flag: 'wx', mode: 0o600 });
const CHLD_LIMIT = 4000;

if (env.FIXTURE_ROLE === 'child' && require.main === module) {
  let stopped = false;
  const finish = reason => {
    if (stopped) return;
    stopped = true;
    clearTimeout(deadline);
    write('child.done', reason);
    process.stdin.destroy();
    process.exit(0);
  };
  const deadline = setTimeout(
    () => finish('deadline'),
    env.FIXTURE_MODE === 'deadline' ? 300 : CHLD_LIMIT
  );
  process.stdin.once('end', () => finish('eof'));
  process.stdin.once('error', () => finish('pipe-error'));
  process.stdin.once('data', data => {
    const status = Number(data.toString());
    assert.ok(status === 0 || status === 1);
    write('child.pid', String(process.pid));
    if (['stall', 'deadline'].includes(env.FIXTURE_MODE)) return; // A stalled operation; event loop stays responsive.
    assert.equal(env.FIXTURE_MODE, 'write');
    write('row.tmp', JSON.stringify({ command: 'update', status }));
    fs.renameSync(name('row.tmp'), name('row'));
    finish('normal');
  });
}
exports.complete = async status => {
  assert.equal(
    process.platform === 'darwin' || process.platform === 'linux',
    true
  );
  const { FIXTURE_MODE, FIXTURE_HOME } = env;
  if (FIXTURE_MODE === 'off') return;
  if (FIXTURE_MODE === 'park') {
    write('ready', String(process.pid));
    await new Promise(resolve => setTimeout(resolve, 6500));
    return;
  }
  // Keep the only parent-side lifetime pipe open while joining. The child
  // never inherits the preload, so it cannot install any signal observer.
  const child = spawn(process.execPath, [env.FIXTURE_SCRIPT], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env: { FIXTURE_ROLE: 'child', FIXTURE_HOME, FIXTURE_MODE },
  });
  child.stdin.on('error', () => {});
  const timer = setTimeout(() => child.kill('SIGKILL'), CHLD_LIMIT + 600);
  try {
    const closed = once(child, 'close');
    child.stdin.write(String(status));
    write('ready', String(process.pid));
    assert.deepEqual(await closed, [0, null]);
  } finally {
    clearTimeout(timer);
    child.stdin.destroy();
  }
};
