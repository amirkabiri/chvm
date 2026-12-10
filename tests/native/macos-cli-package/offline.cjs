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
