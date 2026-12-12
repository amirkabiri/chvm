import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { macDiagnosticsMember, verifyMacDiagnosticsHandoff, verifyPackedMacDiagnosticsMember } from './mac-diagnostics-artifact.mjs';

const source = 'a'.repeat(40);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const meta = hash => ({ schemaVersion: 1, sourceSha: source, target: 'darwin-arm64', helperSha256: hash });
function envelope() {
  // Fixed non-executable fixture for structural checks, not a valid signature.
  const bytes = Buffer.alloc(88);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(0x0100000c, 4);
  bytes.writeUInt32LE(2, 12);
  bytes.writeUInt32LE(2, 16);
  bytes.writeUInt32LE(40, 20);
  bytes.writeUInt32LE(0x1d, 32);
  bytes.writeUInt32LE(16, 36);
  bytes.writeUInt32LE(72, 40);
  bytes.writeUInt32LE(16, 44);
  bytes.writeUInt32LE(0x32, 48);
  bytes.writeUInt32LE(24, 52);
  bytes.writeUInt32LE(1, 56);
  bytes.writeUInt32LE(26 << 16, 60);
  return bytes;
}
test('matches bytes to the workflow inputs and recognizes only the fixed member', () => {
  const bytes = envelope();
  const hash = sha256(bytes);
  assert.deepEqual(verifyMacDiagnosticsHandoff(meta(hash), source, hash, bytes),
    { member: macDiagnosticsMember, sha256: hash, size: 88 });
  assert.throws(() => verifyMacDiagnosticsHandoff({...meta(hash), name: '../extra'}, source, hash, bytes), /metadata/);
  assert.throws(() => verifyMacDiagnosticsHandoff(meta(hash), 'b'.repeat(40), hash, bytes), /metadata/);
  bytes[87] = 1;
  assert.throws(() => verifyMacDiagnosticsHandoff(meta(hash), source, hash, bytes), /helper bytes/);
});
test('rejects different architectures, missing signature commands and inconsistent bounds', () => {
  const check = (offset, value, expected) => {
    const bytes = envelope();
    bytes.writeUInt32LE(value, offset);
    const hash = sha256(bytes);
    assert.throws(() => verifyMacDiagnosticsHandoff(meta(hash), source, hash, bytes), expected);
  };
  check(4, 0x01000007, /Apple Silicon/);
  check(8, 1, /generic ARM64 subtype/);
  check(8, 2, /generic ARM64 subtype/);
  check(8, 0x80000002, /generic ARM64 subtype/);
  check(12, 6, /executable/);
  check(16, 0x10000000, /range/);
  check(20, 0xffffff00, /range/);
  check(32, 0x26, /exactly one/);
  check(36, 128, /command length/);
  check(40, 33, /outside the file/);
  check(44, 0xffffffff, /outside the file/);
  check(48, 0x26, /one Mach-O build version/);
  check(48, 0x24, /legacy Mach-O deployment/);
  check(52, 16, /Truncated Mach-O build version/);
  check(56, 2, /macOS build platform/);
  check(60, 25 << 16, /26.0 deployment target/);
  check(60, 27 << 16, /26.0 deployment target/);
  check(60, (26 << 16) + 256, /26.0 deployment target/);
  check(68, 1, /build version command length/);
});

test('requires an exact 0755 file only when an independently expected helper is supplied', () => {
  const bytes = envelope(), hash = sha256(bytes);
  const handoff = { metadata: meta(hash), sourceSha: source, sha256: hash };
  const member = { name: macDiagnosticsMember, mode: '-rwxr-xr-x' };
  let reads = 0;
  const memberBytes = name => {
    assert.equal(name, macDiagnosticsMember);
    reads++;
    return bytes;
  };
  assert.equal(verifyPackedMacDiagnosticsMember([], memberBytes, undefined), undefined);
  assert.throws(() => verifyPackedMacDiagnosticsMember([member], memberBytes, undefined), /trusted handoff/);
  assert.throws(() => verifyPackedMacDiagnosticsMember([], memberBytes, handoff), /required native helper/);
  assert.throws(() => verifyPackedMacDiagnosticsMember([member, member], memberBytes, handoff), /required native helper/);
  for (const mode of ['lrwxr-xr-x', '-rw-r--r--', '-rwsr-xr-x', '-rwxrwxr-x']) {
    assert.throws(() => verifyPackedMacDiagnosticsMember([{ ...member, mode }], memberBytes, handoff), /regular 0755/);
  }
  assert.equal(reads, 0);
  assert.equal(verifyPackedMacDiagnosticsMember([member], memberBytes, handoff).sha256, hash);
  assert.equal(reads, 1);
  assert.throws(() => verifyPackedMacDiagnosticsMember([member], () => Buffer.alloc(64), handoff), /helper bytes/);
});
