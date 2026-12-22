const assert = require('node:assert/strict');
const fs = require('node:fs');
const cp = require('node:child_process');

const trace = (type, extra = {}) => fs.appendFileSync(process.env.FIXTURE_RECEIPT,
  JSON.stringify({ type, ...extra }) + '\n', { mode: 0o600 });
const deny = () => {
  trace('network');
  throw new Error('Unexpected network in private fixture');
};
require('node:net').Socket.prototype.connect = deny;
require('node:tls').connect = deny;
require('node:http').request = deny;
require('node:https').request = deny;
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest/mac_arm.json');
  assert.equal(options.headers.get('Cache-Control'), 'no-cache');
  return new Response(null, { status: 503 });
};
const spawn = cp.spawn;
cp.spawn = (program, args, options) => {
  assert.ok(program.endsWith('/chvm-diagnostics-macos-arm64'));
  assert.equal(args[0], 'write-lifetime-v2');
  assert.deepEqual(options.stdio, ['pipe', 'pipe', 'ignore', 'pipe']);
  const child = spawn(program, args, options);
  trace('start', { pid: child.pid });
  if (process.env.FIXTURE_STALL === '1') child.stdin.end = () => child.stdin;
  child.once('close', (status, signal) => trace('close', { status, signal }));
  return child;
};
require('node:module').syncBuiltinESMExports();
