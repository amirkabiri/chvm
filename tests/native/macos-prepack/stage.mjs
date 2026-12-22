import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { prepareArtifact, integrityFor } from '../../../scripts/release/npm-artifact.mjs';
import { acceptPreparedCandidate, describePreparedContext } from '../../../scripts/release/accept-prepared-candidate.mjs';
import { macDiagnosticsMember } from '../../../scripts/release/mac-diagnostics-artifact.mjs';

const cwd = process.cwd();
const [nativeDirectory, sourceSha, sha256, sealedDirectory] = process.argv.slice(2);
assert.equal(process.argv.length, 6);
const output = resolve(sealedDirectory);
assert.notEqual(output, cwd);
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }).trim();
assert.equal(git('rev-parse', 'HEAD'), sourceSha);
const metadata = JSON.parse(await readFile(resolve(nativeDirectory, 'handoff.json')));
const input = { sourceSha, sha256, metadata, filename: resolve(nativeDirectory, 'probe') };
const original = await readFile(join(cwd, 'package.json'));
const manifest = JSON.parse(original);
const version = manifest.version;
assert.ok(!manifest.files.includes(macDiagnosticsMember));
const previous = 'v1.18.0';
const lastRelease = { gitTag: previous, gitHead: git('rev-parse', 'refs/tags/' + previous + '^{commit}') };
const nextRelease = {
  gitTag: 'v' + version, gitHead: sourceSha, version,
  notes: 'Offline manifest and after-build inclusion rehearsal; not for distribution.',
};
await mkdir(output);
const scratch = await mkdtemp(join(output, 'scratch-'));
const env = {
  PATH: process.env.PATH, HOME: scratch, LANG: 'C.UTF-8', TMPDIR: scratch,
  CI: 'true', npm_config_cache: join(scratch, 'npm-cache'),
  npm_config_userconfig: join(scratch, 'npmrc'), npm_config_offline: 'true',
};
await writeFile(env.npm_config_userconfig, '');
const mockTar = (artifact, path = artifact.path, integrity = artifact.integrity) => ({
  cwd, lastRelease, nextRelease, expectedIntegrity: integrity, tarball: path,
  descriptor: { ...describePreparedContext(cwd, lastRelease, nextRelease), integrity },
});

const preparedDirectories = [];
let ownsPrepackMember = false;
try {
  const ordinary = await prepareArtifact(cwd, version, env);
  preparedDirectories.push(ordinary.directory);
  assert.equal(ordinary.macDiagnostics, undefined);
  assert.ok(acceptPreparedCandidate(mockTar(ordinary)).has('dist/cli.cjs'));

  // Ordinary manifests cannot enter the fixture-only seam, even with a
  // syntactically valid source/hash supplied by the same-run native job.
  await assert.rejects(prepareArtifact(cwd, version, env, { macDiagnostics: input }), /private-rehearsal only/);
  const stagedManifest = { ...manifest, private: true, files: [...manifest.files, macDiagnosticsMember] };
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ ...stagedManifest, files: manifest.files }, null, 2) + '\n');
  await assert.rejects(prepareArtifact(cwd, version, env, { macDiagnostics: input }), /exactly the native member/);
  await writeFile(join(cwd, 'package.json'), JSON.stringify(stagedManifest, null, 2) + '\n');
  await assert.rejects(prepareArtifact(cwd, version, env, {
    macDiagnostics: { ...input, sourceSha: '0'.repeat(40) },
  }), /source differs/);
  await assert.rejects(prepareArtifact(cwd, version, env, {
    macDiagnostics: { ...input, filename: join(scratch, 'missing') },
  }), { code: 'ENOENT' });
  await assert.rejects(prepareArtifact(cwd, version, env, {
    macDiagnostics: { ...input, sha256: '0'.repeat(64) },
  }), /metadata does not match/);
  const substitute = join(scratch, 'substitute');
  await copyFile(input.filename, substitute);
  await appendFile(substitute, 'different sealed bytes');
  await assert.rejects(prepareArtifact(cwd, version, env, {
    macDiagnostics: { ...input, filename: substitute },
  }), /helper bytes do not match/);
  const nonMachO = Buffer.alloc(88);
  const nonMachOFile = join(scratch, 'wrong-format');
  const nonMachOHash = createHash('sha256').update(nonMachO).digest('hex');
  await writeFile(nonMachOFile, nonMachO);
  await assert.rejects(prepareArtifact(cwd, version, env, {
    macDiagnostics: { ...input, filename: nonMachOFile, sha256: nonMachOHash,
      metadata: { ...metadata, helperSha256: nonMachOHash } },
  }), /thin Mach-O/);

  // The ordinary build has produced dist already. This inert stale file must
  // be removed by a fresh build before the prepared native bytes are injected.
  await writeFile(join(cwd, macDiagnosticsMember), 'stale prebuild file', { flag: 'wx' });
  ownsPrepackMember = true;
  const artifact = await prepareArtifact(cwd, version, env, { macDiagnostics: input });
  preparedDirectories.push(artifact.directory);
  const expected = { metadata, sourceSha, sha256 };
  assert.deepEqual(artifact.macDiagnostics, expected);
  const prepared = mockTar(artifact);
  const bound = { ...prepared, macDiagnostics: expected };
  const assets = acceptPreparedCandidate(bound);
  assert.ok(assets.get('dist/cli.cjs').equals(await readFile(join(cwd, 'dist/cli.cjs'))));
  assert.throws(() => acceptPreparedCandidate(prepared), /without a trusted handoff/);
  assert.throws(() => acceptPreparedCandidate({ ...bound, macDiagnostics: { ...expected, sourceSha: '0'.repeat(40) } }),
    /different source/);
  assert.throws(() => acceptPreparedCandidate({ ...bound, macDiagnostics: { ...expected, sha256: '0'.repeat(64) } }),
    /same-run handoff/);
  assert.throws(() => acceptPreparedCandidate({
    ...mockTar(ordinary), macDiagnostics: expected,
  }), /required native helper member/);

  // Re-seal a locally tampered tar with its own matching SRI but keep the
  // independent authorized helper hash unchanged. It must still be refused.
  const repack = join(scratch, 'repack');
  await mkdir(join(repack, 'package', 'dist'), { recursive: true });
  for (const [name, contents] of assets) await writeFile(join(repack, 'package', name), contents);
  await copyFile(join(cwd, 'LICENSE'), join(repack, 'package', 'LICENSE'));
  await writeFile(join(repack, 'package', macDiagnosticsMember), await readFile(substitute), { mode: 0o755 });
  const rePacked = join(scratch, 'changed-helper.tgz');
  execFileSync('tar', ['-czf', rePacked, '-C', repack, ...[...assets.keys(), 'LICENSE', macDiagnosticsMember]
    .map(member => 'package/' + member)], { env, timeout: 15_000 });
  const rePackedIntegrity = await integrityFor(rePacked);
  assert.throws(() => acceptPreparedCandidate({
    ...mockTar(artifact, rePacked, rePackedIntegrity), macDiagnostics: expected,
  }), /helper bytes do not match/);

  await copyFile(artifact.path, join(output, 'candidate.tgz'));
  await writeFile(join(output, 'binding.json'), JSON.stringify({
    ...prepared.descriptor, nativeSha256: sha256,
  }) + '\n', { flag: 'wx' });
  assert.equal('sha512-' + createHash('sha512').update(await readFile(join(output, 'candidate.tgz'))).digest('base64'),
    artifact.integrity);
  console.log('Ordinary tar unchanged; explicit native tar sealed once with matching post-build bytes.');
  console.log('Absent, wrong-source, wrong-hash and substituted fixture variants refused; no writes to releases.');
} finally {
  await writeFile(join(cwd, 'package.json'), original);
  if (ownsPrepackMember) await rm(join(cwd, macDiagnosticsMember), { force: true });
  for (const dir of preparedDirectories) await rm(dir, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
}
