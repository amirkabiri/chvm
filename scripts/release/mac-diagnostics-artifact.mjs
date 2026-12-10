import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const macDiagnosticsMember = 'dist/chvm-diagnostics-macos-arm64';
const target = 'darwin-arm64';
const maxHelperBytes = 128 * 1024;

export function verifyMacDiagnosticsHandoff(metadata, expectedSource, expectedHash, bytes) {
  assert.match(expectedSource, /^[0-9a-f]{40}$/);
  assert.match(expectedHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(metadata, { schemaVersion: 1, sourceSha: expectedSource, target, helperSha256: expectedHash },
    'Native artifact metadata does not match the same-run handoff');
  assert.ok(Buffer.isBuffer(bytes) && bytes.length >= 48 && bytes.length <= maxHelperBytes, 'Unexpected native helper size');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedHash, 'Native helper bytes do not match the same-run hash');
  // Envelope/architecture checks only. A macOS consumer must still run strict
  // codesign validation and an executable smoke test against these exact bytes.
  assert.equal(bytes.readUInt32LE(0), 0xfeedfacf, 'Expected a thin Mach-O 64-bit file');
  assert.equal(bytes.readUInt32LE(4), 0x0100000c, 'Expected Apple Silicon');
  assert.equal(bytes.readUInt32LE(12), 2, 'Expected a Mach-O executable');
  const commands = bytes.readUInt32LE(16);
  const end = 32 + bytes.readUInt32LE(20);
  assert.ok(commands > 0 && commands <= 128 && end <= bytes.length, 'Unexpected Mach-O command range');
  let cursor = 32, signatures = 0;
  for (let i = 0; i < commands; i++) {
    assert.ok(cursor + 8 <= end, 'Truncated Mach-O command');
    const kind = bytes.readUInt32LE(cursor);
    const size = bytes.readUInt32LE(cursor + 4);
    assert.ok(size >= 8 && size % 8 === 0 && cursor + size <= end, 'Invalid Mach-O command length');
    if (kind === 0x1d) {
      assert.equal(size, 16, 'Unexpected Mach-O signature command layout');
      const offset = bytes.readUInt32LE(cursor + 8);
      const length = bytes.readUInt32LE(cursor + 12);
      assert.ok(length > 0 && offset >= end && offset + length <= bytes.length, 'Mach-O signature bytes are absent or outside the file');
      signatures++;
    }
    cursor += size;
  }
  assert.equal(cursor, end, 'Mach-O command table length differs from its declaration');
  assert.equal(signatures, 1, 'Expected exactly one Mach-O signature command');
  return { member: macDiagnosticsMember, sha256: expectedHash, size: bytes.length };
}
