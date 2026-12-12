import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptPreparedCandidate, describePreparedContext } from '../../../scripts/release/accept-prepared-candidate.mjs';

const [tarball, artifact, expectedSource, expectedHash, npmIntegrity, previous] = process.argv.slice(2);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', timeout: 10_000 }).trim();
assert.equal(git('rev-parse', 'HEAD'), expectedSource);
const version = JSON.parse(readFileSync('package.json')).version;
const lastRelease = { gitTag: previous, gitHead: git('rev-parse', 'refs/tags/' + previous + '^{commit}') };
const nextRelease = { gitTag: 'v' + version, gitHead: expectedSource, version, notes: 'Private diagnostics rehearsal; no publication.' };
const metadata = JSON.parse(readFileSync(join(artifact, 'handoff.json')));
const bytes = readFileSync(tarball);
assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), npmIntegrity);
const args = {
  cwd: process.cwd(), lastRelease, nextRelease,
  descriptor: { ...describePreparedContext(process.cwd(), lastRelease, nextRelease), integrity: npmIntegrity },
  expectedIntegrity: npmIntegrity, tarball,
};
assert.throws(() => acceptPreparedCandidate(args), /without a trusted handoff/);
assert.throws(() => acceptPreparedCandidate({
  ...args, macDiagnostics: { sourceSha: expectedSource, sha256: '0'.repeat(64), metadata },
}), /same-run handoff/);
const assets = acceptPreparedCandidate({
  ...args, macDiagnostics: { sourceSha: expectedSource, sha256: expectedHash, metadata },
});
assert.ok(assets.get('dist/cli.cjs').equals(readFileSync('dist/cli.cjs')));
console.log('Verified real-manifest rehearsal tarball, exact CLI bundle, and the scoped native helper handoff.');
