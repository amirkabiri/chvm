const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const [program, home, phase, gateFd] = process.argv.slice(2);
assert.ok(['plain', 'pre', 'post', 'blocked'].includes(phase));
const child = spawn(program, ['write-lifetime-fixture', home, phase], {
  cwd: '/',
  env: {},
  stdio: ['pipe', 'pipe', 'ignore', 'pipe', Number(gateFd)],
});
child.stdin.on('error', () => {});
child.stdio[3].on('error', () => {});
child.stdout.pipe(process.stdout, { end: false });
child.on('error', () => { process.exitCode = 1; });
child.on('spawn', () => {
  console.log(JSON.stringify({ pid: child.pid }));
  child.stdin.end('1\tupdate\tcommand-failed\t500\n');
});
child.once('close', (status, signal) => {
  child.stdio[3].destroy();
  console.log(JSON.stringify({ status, signal }));
});
