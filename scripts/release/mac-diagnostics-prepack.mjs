import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { macDiagnosticsMember, verifyMacDiagnosticsHandoff } from './mac-diagnostics-artifact.mjs';

const maxNativeBytes = 128 * 1024;
const ordinaryFiles = ['dist/cli.cjs', 'README.md', 'package.json', 'CHANGELOG.md'];

// Explicit read-only rehearsal seam. The default stage and protected writer do
// not pass this input. Use only a fresh private checkout prepared by the caller.
export async function prepareMacDiagnosticsInput(cwd, manifest, input) {
  assert.equal(manifest.private, true, 'Native helper admission is private-rehearsal only');
  assert.deepEqual(manifest.files, [...ordinaryFiles, macDiagnosticsMember],
    'Rehearsal manifest must authorize exactly the native member');
  const { sourceSha, sha256, metadata, filename } = input;
  assert.match(sourceSha ?? '', /^[a-f0-9]{40}$/);
  assert.match(sha256 ?? '', /^[a-f0-9]{64}$/);
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd, encoding: 'utf8', timeout: 10_000,
  }).trim(), sourceSha, 'Native helper source differs from the staging checkout');
  assert.ok(isAbsolute(filename), 'Native helper input must be an absolute file');
  const opened = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes;
  try {
    const before = await opened.stat();
    assert.ok(before.isFile() && before.nlink === 1 && before.size >= 48 && before.size <= maxNativeBytes,
      'Native helper input must be one bounded regular file');
    // Never allocate according to untrusted input or read beyond the bound if
    // another process appends after the initial stat.
    const buffer = Buffer.alloc(before.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const { bytesRead } = await opened.read(buffer, count, buffer.length - count, count);
      if (bytesRead === 0) break;
      count += bytesRead;
    }
    const after = await opened.stat();
    assert.ok(count === before.size && after.size === before.size && after.mtimeMs === before.mtimeMs &&
      after.ctimeMs === before.ctimeMs && after.nlink === 1, 'Native helper input changed while reading');
    bytes = buffer.subarray(0, count);
  } finally {
    await opened.close();
  }
  verifyMacDiagnosticsHandoff(metadata, sourceSha, sha256, bytes);
  return {
    bytes,
    binding: Object.freeze({ sourceSha, sha256, metadata: Object.freeze({ ...metadata }) }),
  };
}

export async function installMacDiagnosticsAfterBuild(cwd, verified) {
  assert.ok((await lstat(join(cwd, 'dist'))).isDirectory(), 'Rehearsal dist must be a directory');
  const target = await open(join(cwd, macDiagnosticsMember), 'wx', 0o700);
  try {
    await target.writeFile(verified.bytes);
    await target.chmod(0o755);
  } finally {
    await target.close();
  }
}
