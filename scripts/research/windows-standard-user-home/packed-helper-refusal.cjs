#!/usr/bin/env node
// Research bin template only. No acceptance/exec path until stock native
// trust and held OS-loaded-object binding exist; never include in chvm.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const pin = '__EXACT_FIXTURE_SHA256__';
const folder = __dirname;
const member = path.join(folder, 'chvm-storage-win32-x64.exe');
const max = 4 * 1024 * 1024;

function inspect() {
  if (!fs.lstatSync(folder).isDirectory() || fs.realpathSync.native(folder) !== folder)
    return 'non-direct';
  let named;
  try {
    named = fs.lstatSync(member, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT') return 'absent';
    throw error;
  }
  if (!named.isFile() || named.nlink !== 1n || fs.realpathSync.native(member) !== member)
    return 'non-direct';
  if (named.size < 256n || named.size > BigInt(max)) return 'bad-image';

  const fd = fs.openSync(member, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const held = fs.fstatSync(fd, { bigint: true });
    if (!held.isFile() || held.nlink !== 1n || held.dev !== named.dev || held.ino !== named.ino ||
        held.size !== named.size) return 'non-direct';
    const bytes = Buffer.alloc(Number(held.size));
    for (let pos = 0; pos < bytes.length;) {
      const seen = fs.readSync(fd, bytes, pos, bytes.length - pos, pos);
      if (seen === 0) return 'bad-image';
      pos += seen;
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, bytes.length) !== 0) return 'bad-image';
    if (createHash('sha256').update(bytes).digest('hex') !== pin) return 'digest-mismatch';
    if (bytes.readUInt16LE(0) !== 0x5a4d) return 'bad-image';
    const pe = bytes.readUInt32LE(0x3c);
    const opt = pe + 24;
    if (pe < 0x40 || opt + 152 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550 ||
        bytes.readUInt16LE(pe + 4) !== 0x8664 || bytes.readUInt16LE(pe + 20) < 152 ||
        opt + bytes.readUInt16LE(pe + 20) > bytes.length ||
        bytes.readUInt16LE(opt) !== 0x20b || bytes.readUInt32LE(opt + 108) <= 4)
      return 'bad-image';
    const certAt = bytes.readUInt32LE(opt + 144);
    const certSize = bytes.readUInt32LE(opt + 148);
    if (certAt === 0 && certSize === 0) return 'unsigned';
    if (!certAt || !certSize || certAt + certSize > bytes.length) return 'bad-image';
    // Presence/shape of a certificate table is not Authenticode trust.
    return 'native-verifier-unavailable';
  } finally {
    fs.closeSync(fd);
  }
}

if (process.argv.length !== 4 || process.argv[2] !== 'install' || process.argv[3] !== '70') {
  process.exitCode = 64;
} else {
  let verdict;
  try {
    verdict = inspect();
  } catch {
    verdict = 'unavailable';
  }
  process.stdout.write('M70_PACK_REFUSED=' + verdict + '\n');
  process.exitCode = 65;
}
