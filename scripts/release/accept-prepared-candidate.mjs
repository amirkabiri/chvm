import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { macDiagnosticsMember, verifyPackedMacDiagnosticsMember } from './mac-diagnostics-artifact.mjs';

const packageFiles = ['CHANGELOG.md', 'README.md', 'package.json', 'dist/cli.cjs'];
const packageLimit = 32 * 1024 * 1024;
const hash = (algorithm, input, encoding = 'hex') =>
  createHash(algorithm).update(input).digest(encoding);
const sha256 = input => hash('sha256', input);
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }).trim();

export function describePreparedContext(cwd, lastRelease, nextRelease) {
  const sourceSha = git(cwd, 'rev-parse', 'HEAD');
  assert.equal(nextRelease.gitHead, sourceSha, 'Semantic release source moved');
  assert.match(lastRelease.gitTag, /^v\d+\.\d+\.\d+$/, 'Expected a stable predecessor tag');
  assert.match(nextRelease.version, /^\d+\.\d+\.\d+$/, 'Expected a stable candidate version');
  assert.equal(nextRelease.gitTag, 'v' + nextRelease.version);
  const lastTagSha = git(cwd, 'rev-parse', 'refs/tags/' + lastRelease.gitTag + '^{commit}');
  assert.equal(lastTagSha, lastRelease.gitHead, 'Predecessor tag no longer matches the semantic plan');
  const notesDate = new Date(git(cwd, 'show', '-s', '--format=%cI', 'HEAD')).toISOString().slice(0, 10);
  assert.equal(typeof nextRelease.notes, 'string');
  assert.ok(nextRelease.notes.length > 0, 'A candidate needs release notes');
  const packageBytes = readFileSync(join(cwd, 'package.json'));
  const meta = JSON.parse(packageBytes);
  assert.equal(meta.name, 'chvm');
  assert.equal(meta.version, nextRelease.version, 'Working manifest version differs from the release plan');
  return {
    sourceSha, notesDate, lastTag: lastRelease.gitTag, lastTagSha,
    version: nextRelease.version, tag: nextRelease.gitTag, notesHash: sha256(nextRelease.notes),
    packageHash: sha256(packageBytes),
    changelogHash: sha256(readFileSync(join(cwd, 'CHANGELOG.md'))),
    readmeHash: sha256(readFileSync(join(cwd, 'README.md'))),
    policyHash: sha256(readFileSync(join(cwd, '.releaserc.json'))),
  };
}

function tarBuffer(bytes, args) {
  return execFileSync('tar', args, {
    input: bytes, timeout: 15_000, maxBuffer: packageLimit,
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8', LC_ALL: 'C' },
  });
}

// Read only the byte sequence authenticated by the earlier job, never blindly
// unpack archive paths. Only fixed, unique, regular members may become assets.
export function acceptPreparedCandidate({ cwd, lastRelease, nextRelease, descriptor, expectedIntegrity, tarball, macDiagnostics }) {
  assert.match(expectedIntegrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  const prepared = describePreparedContext(cwd, lastRelease, nextRelease);
  assert.deepEqual(descriptor, { ...prepared, integrity: expectedIntegrity },
    'Candidate descriptor does not match the prepared semantic release context');
  const bytes = readFileSync(tarball);
  assert.ok(bytes.length > 0 && bytes.length <= packageLimit, 'Unexpected compressed candidate size');
  assert.equal('sha512-' + hash('sha512', bytes, 'base64'), expectedIntegrity, 'Candidate archive integrity mismatch');

  const listing = tarBuffer(bytes, ['-tvzf', '-']).toString('utf8').trimEnd().split('\n');
  const allowed = new Set([...packageFiles, 'LICENSE', macDiagnosticsMember]);
  const members = new Map();
  for (const line of listing) {
    const match = /^(-\S+)\s+\S+\s+\d+\s+\S+\s+\S+\s+package\/([A-Za-z0-9./-]+)$/.exec(line);
    assert.ok(match && allowed.has(match[2]), 'Unexpected or non-regular package member');
    const [, mode, name] = match;
    assert.ok(!members.has(name), 'Duplicate package member: ' + name);
    members.set(name, { name, mode });
  }
  const readMember = file => {
    assert.ok(members.has(file), 'Missing package member: ' + file);
    const body = tarBuffer(bytes, ['-xOzf', '-', '--', 'package/' + file]);
    assert.ok(body.length > 0, 'Empty package member: ' + file);
    return body;
  };
  // Stable release callers do not set this yet; the helper is still forbidden.
  if (macDiagnostics !== undefined) {
    assert.equal(macDiagnostics.sourceSha, prepared.sourceSha, 'Native helper handoff came from a different source');
  }
  verifyPackedMacDiagnosticsMember([...members.values()], readMember, macDiagnostics);
  const assets = new Map(packageFiles.map(file => [file, readMember(file)]));
  // The license belongs in npm's tarball, not as a separate GitHub asset.
  assert.ok(readMember('LICENSE').equals(readFileSync(join(cwd, 'LICENSE'))),
    'LICENSE in archive does not match prepared contents');
  for (const [file, key] of [['package.json', 'packageHash'], ['CHANGELOG.md', 'changelogHash'], ['README.md', 'readmeHash']]) {
    assert.equal(sha256(assets.get(file)), prepared[key], file + ' in archive does not match prepared contents');
  }
  return assets;
}

// Caller owns a fresh temp directory. Fixed names only, and no replacements.
export function materializeCandidateAssets(directory, assets) {
  mkdirSync(directory);
  for (const file of packageFiles) {
    const target = join(directory, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, assets.get(file), { flag: 'wx' });
  }
}
