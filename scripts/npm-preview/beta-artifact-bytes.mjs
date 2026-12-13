import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import AdmZip from 'adm-zip';
import { identity, inspect } from './preview.mjs';

const maxTarBytes = 4 * 1024 * 1024;
const memberLimits = new Map([['preview.json', 2048], ['preview.tgz', maxTarBytes]]);
const maxZipBytes = maxTarBytes + 16 * 1024;

function storedMembers(bytes) {
  // The reviewed upload step uses compression-level: 0. Admit only its small
  // two-member stored envelope, without extracting any file to disk.
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50, 'Expected one ordinary ZIP end record');
  assert.equal(bytes.readUInt32LE(end + 4), 0, 'Multi-disk ZIP is not admitted');
  assert.equal(bytes.readUInt16LE(end + 8), memberLimits.size, 'Wrong ZIP member count');
  assert.equal(bytes.readUInt16LE(end + 10), memberLimits.size, 'Wrong ZIP member count');
  assert.equal(bytes.readUInt16LE(end + 20), 0, 'ZIP comments are not admitted');
  const central = bytes.readUInt32LE(end + 16);
  assert.ok(central > 0 && central + bytes.readUInt32LE(end + 12) === end, 'Invalid ZIP directory bounds');

  const zip = new AdmZip(bytes, { readEntries: true });
  const entries = zip.getEntries();
  assert.equal(entries.length, memberLimits.size, 'Unexpected ZIP member list');
  const loaded = new Map();
  let boundary = 0;
  for (const entry of entries.sort((left, right) => left.header.offset - right.header.offset)) {
    const name = entry.entryName;
    const limit = memberLimits.get(name);
    const header = entry.header;
    assert.ok(limit && !loaded.has(name) && !entry.isDirectory &&
      ((header.attr >>> 16) & 0o170000) === 0o100000, 'Unexpected, duplicate, or non-regular ZIP member');
    assert.ok(header.size > 0 && header.size <= limit && header.compressedSize === header.size &&
      header.method === 0 && (header.flags & ~0x0808) === 0,
    'Expected a bounded stored ZIP member');
    assert.ok(header.extraLength === 0 && header.commentLength === 0 && header.diskNumStart === 0,
      'ZIP entry extensions are not admitted');

    const offset = header.offset;
    assert.ok(offset === boundary && offset + 30 <= central &&
      bytes.readUInt32LE(offset) === 0x04034b50, 'Wrong ZIP local record bounds');
    assert.equal(bytes.readUInt16LE(offset + 6), header.flags, 'ZIP member flags disagree');
    assert.equal(bytes.readUInt16LE(offset + 8), header.method, 'ZIP member method disagrees');
    const localNameLength = bytes.readUInt16LE(offset + 26);
    const data = offset + 30 + localNameLength;
    const dataEnd = data + header.size;
    assert.ok(dataEnd <= central && bytes.readUInt16LE(offset + 28) === 0 &&
      bytes.subarray(offset + 30, data).equals(Buffer.from(name)), 'ZIP member name or bounds disagree');

    const localValues = [14, 18, 22].map(field => bytes.readUInt32LE(offset + field));
    const recorded = [header.crc, header.compressedSize, header.size];
    if (header.flags & 8) {
      assert.deepEqual(localValues, [0, 0, 0], 'Unexpected ZIP streaming header fields');
      boundary = dataEnd + 16;
      assert.ok(boundary <= central && bytes.readUInt32LE(dataEnd) === 0x08074b50,
        'Invalid ZIP member descriptor bounds');
      assert.deepEqual([4, 8, 12].map(field => bytes.readUInt32LE(dataEnd + field)), recorded,
        'ZIP member descriptor disagrees');
    } else {
      boundary = dataEnd;
      assert.deepEqual(localValues, recorded, 'ZIP member local metadata disagrees');
    }

    const value = entry.getData(); // existing stored-reader CRC verification
    assert.equal(value.length, header.size, 'Wrong ZIP member length');
    loaded.set(name, value);
  }
  assert.equal(boundary, central, 'Unexpected ZIP member padding or trailing data');
  return loaded;
}

// Developer-only pure verifier. Supply the exact separately reviewed digest
// tuple and metadata result; no network, publication, approval or archive
// extraction occurs here. This proves bytes against those supplied inputs.
export function verifySealedPreviewArtifact(expected, candidate, bytes) {
  assert.ok(typeof expected?.artifactId === 'string' && /^[1-9][0-9]{0,14}$/.test(expected.artifactId),
    'Expected a reviewed GitHub artifact ID');
  assert.ok(typeof expected.artifactDigest === 'string' && /^sha256:[a-f0-9]{64}$/.test(expected.artifactDigest),
    'Expected a reviewed artifact ZIP digest');
  assert.ok(typeof expected.integrity === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(expected.integrity),
    'Expected a separately reviewed npm tarball integrity');
  const id = identity({ pr: expected.pr, head: expected.prHead, main: expected.sourceCommit, run: expected.runId });
  assert.equal(candidate?.runId, expected.runId, 'Verified artifact run does not match');
  assert.equal(candidate?.sourceCommit, expected.sourceCommit, 'Verified artifact source does not match');
  assert.equal(candidate?.artifactId, expected.artifactId, 'Verified artifact ID does not match');
  assert.equal(candidate?.artifactDigest, expected.artifactDigest, 'Verified artifact digest does not match');
  assert.ok(Buffer.isBuffer(bytes) && bytes.length >= 22 && bytes.length <= maxZipBytes,
    'Expected bounded artifact ZIP bytes');
  assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), expected.artifactDigest,
    'Downloaded artifact ZIP bytes do not match its digest');

  const members = storedMembers(bytes);
  const descriptor = Buffer.from(JSON.stringify({ ...id, integrity: expected.integrity }, null, 2) + '\n');
  assert.ok(members.get('preview.json').equals(descriptor), 'Preview descriptor bytes do not match the reviewed seal');
  const tarball = members.get('preview.tgz');
  assert.equal(inspect(tarball, id), expected.integrity, 'Preview tarball bytes do not match the reviewed seal');
  return Object.freeze({ id: Object.freeze(id), artifactId: expected.artifactId,
    artifactDigest: expected.artifactDigest, integrity: expected.integrity, tarball });
}
