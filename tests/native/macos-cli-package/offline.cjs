'use strict';
// Only a synthetic local response; every real transport is prohibited.
const fs = require('node:fs'), assert = require('node:assert/strict'), Emitter = require('node:events');
const net = require('node:net'), tls = require('node:tls'), http = require('node:http'), https = require('node:https');
function deny() { throw new Error('fixture prohibits real network'); }
net.connect = net.createConnection = net.Socket.prototype.connect = tls.connect = globalThis.fetch = http.request = http.get = https.get = deny;
https.request = (url, options, callback) => {
  assert.equal(options.method, 'POST');
  assert.equal(new URL(url).hostname.endsWith('.ingest.us.sentry.io'), true);
  const req = new Emitter();
  req.end = body => {
    fs.appendFileSync(process.env.CHVM_FIXTURE_RECEIPT, Buffer.from(body).toString('utf8') + '\n');
    const reply = new Emitter();
    reply.statusCode = 200;
    reply.resume = () => queueMicrotask(() => { reply.emit('data', Buffer.from('{}')); reply.emit('end'); });
    callback(reply);
  };
  return req;
};

const child = require('node:child_process');
const spawn = child.spawnSync;
child.spawnSync = function(command, ...args) {
  const output = process.env.CHVM_FIXTURE_HELPER_TIMES;
  if (!output || require('node:path').basename(command) !== 'chvm-diagnostics-macos-arm64') {
    return spawn.call(this, command, ...args);
  }
  if (process.env.CHVM_FIXTURE_DENY_HELPER === '1') {
    fs.appendFileSync(output, "unexpected helper call\n");
    throw new Error('fixture forbids running the helper on an older host');
  }
  const started = process.hrtime.bigint();
  const operation = args[0]?.[0];
  const stall = process.env.CHVM_FIXTURE_STALL_HELPER === operation;
  // Exercise the real spawnSync deadline and signal on a harmless process
  // without changing the sealed helper, its signature, or production options.
  const reject = operation === 'write-v1' && process.env.CHVM_FIXTURE_REJECT_WRITE === '1';
  let p;
  if (reject) {
    assert.equal(stall, false);
    assert.match(args[1].input, /^1\topen\tcommand-failed\t[0-9]+\n$/);
    p = spawn.call(this, command, args[0], { ...args[1], input: '9' + args[1].input.slice(1) });
  } else {
    p = stall
      ? spawn.call(this, '/bin/sleep', ['2'], args[1])
      : spawn.call(this, command, ...args);
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  fs.appendFileSync(output, JSON.stringify({
    durationMs: ms, operation, status: p.status, code: p.error?.code ?? null,
    ...(stall ? { signal: p.signal, deadlineMs: args[1]?.timeout } : {}),
  }) + '\n');
  return p;
};
