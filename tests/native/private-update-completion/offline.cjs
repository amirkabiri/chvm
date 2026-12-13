'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const child = require('node:child_process');
const net = require('node:net');
const tls = require('node:tls');
const http = require('node:http');
const https = require('node:https');

function deny() { throw new Error('The fixture does not permit live traffic'); }
net.connect = net.createConnection = net.Socket.prototype.connect = tls.connect =
  http.request = http.get = https.request = https.get = deny;
globalThis.fetch = async input => {
  assert.equal(new URL(input).hostname, 'raw.githubusercontent.com');
  return new Response(null, { status: 503 });
};

let lookedForHelper = false;
let eligibleHelperMode = false;
let observedCounts;
const stat = fs.lstatSync;
fs.lstatSync = function(file) {
  const result = Reflect.apply(stat, this, arguments);
  if (typeof file === 'string' && path.basename(file) === 'chvm-diagnostics-macos-arm64') {
    lookedForHelper = true;
    eligibleHelperMode = Boolean(result?.isFile() && (result.mode & 0o111) !== 0 &&
      (result.mode & 0o6022) === 0);
  }
  return result;
};
const listenerCount = process.listenerCount;
process.listenerCount = function(event) {
  const count = Reflect.apply(listenerCount, this, [event]);
  if (lookedForHelper && !observedCounts && (event === 'SIGINT' || event === 'SIGTERM')) {
    observedCounts = {
      sigint: Reflect.apply(listenerCount, process, ['SIGINT']),
      sigterm: Reflect.apply(listenerCount, process, ['SIGTERM']),
    };
  }
  return count;
};
process.once('exit', () => {
  const signalExit = process.__signal_exit_emitter__?.count;
  const report = {
    lookedForHelper, eligibleHelperMode, counts: observedCounts ?? null,
    bundledSignalExitPresent: Number.isSafeInteger(signalExit) && signalExit > 0,
    appleSilicon: process.platform === 'darwin' && process.arch === 'arm64',
    optInSeen: process.env.CHVM_PRIVATE_MAC_DIAGNOSTICS_REHEARSAL === '1',
  };
  fs.writeFileSync(process.env.CHVM_FIXTURE_COMPLETION_RECEIPT + '.gate', JSON.stringify(report) + '\n');
});

const spawn = child.spawn;
let calls = 0;
child.spawn = function(file, args, options) {
  if (path.basename(file) !== 'chvm-diagnostics-macos-arm64') return Reflect.apply(spawn, this, arguments);
  assert.equal(++calls, 1);
  assert.equal(args[0], 'write-v1');
  assert.equal(options.detached, false);
  assert.deepEqual(options.env, {});
  const forceSignal = process.env.CHVM_FIXTURE_COMPLETION_SIGNAL;
  assert.ok(forceSignal === undefined || ['SIGINT', 'SIGTERM'].includes(forceSignal));
  const stall = process.env.CHVM_FIXTURE_COMPLETION_STALL === '1' || forceSignal;
  const result = Reflect.apply(spawn, this, stall ? ['/bin/sleep', ['2'], options] : [file, args, options]);
  const receipt = process.env.CHVM_FIXTURE_COMPLETION_RECEIPT;
  fs.appendFileSync(receipt, JSON.stringify({ type: 'spawn', pid: result.pid }) + '\n');
  result.once('close', (code, signal) => {
    fs.appendFileSync(receipt, JSON.stringify({ type: 'close', code, signal }) + '\n');
  });
  // Same signal as a user interruption. Only this synthetic process is
  // targeted. Give the real completion code time to register close handlers.
  if (forceSignal) queueMicrotask(() => process.kill(process.pid, forceSignal));
  return result;
};
