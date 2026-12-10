import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const root = await mkdtemp(join(tmpdir(), 'chvm-conpty fixture '));
const executable = join(process.env.RUNNER_TEMP, 'chvm-conpty.exe');
const payload = join(root, 'inert probe.cjs');
const marker = join(root, 'tty.json');
const gate = join(root, 'parent-returned');
const child = join(root, 'detached-done');
const env = { ...process.env, CHVM_CONPTY_FIXTURE: root };
try {
  await writeFile(payload, `
    const { existsSync, renameSync, writeFileSync } = require('node:fs');
    const { join } = require('node:path');
    const { spawn } = require('node:child_process');
    const root = process.env.CHVM_CONPTY_FIXTURE;
    if (process.argv[2] === 'detached') {
      const stop = Date.now() + 7000;
      const timer = setInterval(() => {
        if (existsSync(join(root, 'parent-returned'))) {
          writeFileSync(join(root, 'detached-pending'), 'done');
          renameSync(join(root, 'detached-pending'), join(root, 'detached-done'));
          clearInterval(timer);
        } else if (Date.now() >= stop) {
          clearInterval(timer);
          process.exitCode = 1;
        }
      }, 20);
    } else {
      const tty = [process.stdin, process.stdout, process.stderr].map(s => Boolean(s.isTTY));
      writeFileSync(join(root, 'tty.json'), JSON.stringify(tty));
      process.stdout.write('CONPTY_STDOUT_MARKER' + String.fromCharCode(10));
      process.stderr.write('CONPTY_STDERR_MARKER' + String.fromCharCode(10));
      if (tty.every(Boolean)) {
        const worker = spawn(process.execPath, [__filename, 'detached'],
          { detached: true, stdio: 'ignore', windowsHide: true });
        worker.unref();
      }
    }
  `);
  const pipes = spawnSync(process.execPath, [payload], { env, encoding: 'utf8', timeout: 5000 });
  assert.ifError(pipes.error);
  assert.equal(pipes.status, 0);
  assert.equal(pipes.stdout.trim(), 'CONPTY_STDOUT_MARKER');
  assert.equal(pipes.stderr.trim(), 'CONPTY_STDERR_MARKER');
  assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), [false, false, false]);
  await assert.rejects(access(child), { code: 'ENOENT' });

  const screen = execFileSync(executable, [process.execPath, payload], {
    env, encoding: 'utf8', timeout: 9000, maxBuffer: 15000,
  });
  assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), [true, true, true]);
  assert.match(screen, /CONPTY_STDOUT_MARKER/);
  assert.match(screen, /CONPTY_STDERR_MARKER/);
  await assert.rejects(access(child), { code: 'ENOENT' });
  await writeFile(gate, '\n');
  const stop = Date.now() + 5000;
  for (;;) {
    try { assert.equal(await readFile(child, 'utf8'), 'done'); break; }
    catch (error) {
      if (error.code !== 'ENOENT' || Date.now() >= stop) throw error;
      await sleep(20);
    }
  }
  console.log('Windows ConPTY: three TTY inputs, combined screen, separate redirected streams, worker survived parent exit and console close.');
} finally {
  await rm(root, { recursive: true, force: true });
}
