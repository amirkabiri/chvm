'use strict';

const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const revision = '900000001';
const object = 'Win_x64/' + revision + '/chrome-win.zip';
const metadata = new URL('https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o');
metadata.searchParams.set('delimiter', '/');
metadata.searchParams.set('prefix', 'Win_x64/' + revision + '/');
metadata.searchParams.set('fields', 'items(kind,mediaLink,metadata,name,size,crc32c,contentEncoding,updated),kind,prefixes,nextPageToken');
const media = 'https://storage.googleapis.com/download/storage/v1/b/chromium-browser-snapshots/o/' +
  encodeURIComponent(object) + '?alt=media';

function blocked() {
  fs.appendFileSync(process.env.CHVM_FIXTURE_DENIED, 'unexpected network or subprocess\n');
  throw new Error('Offline fixture blocked a non-fixture operation.');
}

globalThis.fetch = async (url) => {
  if (process.env.CHVM_FIXTURE_ALLOW !== '1') return blocked();
  const archive = fs.readFileSync(process.env.CHVM_FIXTURE_ZIP);
  if (url === metadata.href) {
    fs.appendFileSync(process.env.CHVM_FIXTURE_TRACE, 'metadata\n');
    return Response.json({ items: [{ name: object, size: String(archive.length), mediaLink: media }] });
  }
  if (url === media) {
    fs.appendFileSync(process.env.CHVM_FIXTURE_TRACE, 'archive\n');
    return new Response(archive, { headers: { 'content-length': String(archive.length) } });
  }
  return blocked();
};

const net = require('node:net');
net.Socket.prototype.connect = blocked;
for (const module of [require('node:http'), require('node:https')]) {
  module.request = blocked;
  module.get = blocked;
}
const child = require('node:child_process');
for (const method of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  child[method] = blocked;
}
syncBuiltinESMExports();
