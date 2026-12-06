import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { verifyConditions as verifyNpm } from '@semantic-release/npm';
import { prepareStagedRelease } from './staged-release.mjs';

const exec = promisify(execFile);
const registry = 'https://registry.npmjs.org/';
const artifacts = new Map();

async function npmResult(args, cwd, env) {
  return exec('npm', args, {
    cwd, env, encoding: 'utf8', timeout: 180_000, maxBuffer: 4 * 1024 * 1024,
  });
}

async function npm(args, cwd, env) {
  return (await npmResult(args, cwd, env)).stdout;
}

export async function integrityFor(path) {
  return 'sha512-' + createHash('sha512').update(await readFile(path)).digest('base64');
}

function buildEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^(?:ACTIONS_ID_TOKEN_.+|NPM_TOKEN|NODE_AUTH_TOKEN|GH_TOKEN|GITHUB_TOKEN)$/i.test(key)
  ));
}

export async function prepareArtifact(cwd, version, env = process.env) {
  const manifest = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'chvm');
  assert.equal(manifest.version, version, 'Package version was not set before packing');

  const directory = await mkdtemp(join(tmpdir(), 'chvm-release-'));
  try {
    const isolatedEnv = buildEnv(env);
    await npm(['run', 'build'], cwd, isolatedEnv);
    const entries = JSON.parse(await npm(
      ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', directory],
      cwd, isolatedEnv
    ));
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.equal(entry.name, 'chvm');
    assert.equal(entry.version, version);
    assert.equal(entry.filename, `chvm-${version}.tgz`);
    const path = join(directory, entry.filename);
    assert.equal(await integrityFor(path), entry.integrity, 'Packed bytes differ from npm integrity');
    await npm(['run', 'test:pack', '--', path, version, entry.integrity], cwd, isolatedEnv);
    return { directory, path, integrity: entry.integrity, version };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function assertCandidate(artifact) {
  assert.equal(await integrityFor(artifact.path), artifact.integrity,
    'Verified tarball bytes changed before publishing');
}

export async function rehearseCandidate(artifact, cwd, env = process.env) {
  await assertCandidate(artifact);
  const output = JSON.parse(await npm(
    ['publish', resolve(artifact.path), '--dry-run', '--offline', '--ignore-scripts', '--json', '--tag', 'rehearsal'],
    cwd, buildEnv(env)
  ));
  assert.equal(output.name, 'chvm');
  assert.equal(output.version, artifact.version);
  assert.equal(output.integrity, artifact.integrity,
    'npm publish --dry-run saw different bytes');
}

export async function verifyConditions(_, context) {
  // Use the existing auth checks, including npm trusted publishing detection.
  // The standard npm plugin still sets the version, but never publishes.
  await verifyNpm({ npmPublish: true }, context);
}

export async function prepare(_, { cwd, env, lastRelease, nextRelease, logger }) {
  const { path, version, integrity, assets } = prepareStagedRelease({ cwd, env, lastRelease, nextRelease });
  await mkdir(join(cwd, 'dist'), { recursive: true });
  // The other GitHub assets were verified against their prepared checkout bytes.
  // The executable is restored from the already-tested tarball, never rebuilt.
  await writeFile(join(cwd, 'dist', 'cli.cjs'), assets.get('dist/cli.cjs'), { flag: 'wx' });
  artifacts.set(nextRelease.version, { path, version, integrity });
  logger.log('Accepted same-run release candidate %s (%s)', version, integrity);
}

export async function publish(_, { cwd, env, nextRelease, logger }) {
  const artifact = artifacts.get(nextRelease.version);
  assert.ok(artifact, 'No tested release candidate exists');
  try {
    await assertCandidate(artifact);
    const tag = nextRelease.channel ?? 'latest';
    const output = await npmResult(
      ['publish', resolve(artifact.path), '--ignore-scripts', '--provenance', '--json',
        '--dry-run=false', '--offline=false', '--loglevel=notice',
        '--registry', registry, '--access', 'public', '--tag', tag],
      cwd, env
    );
    const published = JSON.parse(output.stdout);
    assert.equal(published.integrity, artifact.integrity, 'npm publish reported different bytes');
    const notices = output.stderr.split(/\r?\n/).filter(line =>
      /Publishing to https:\/\/registry\.npmjs\.org\/|Signed provenance statement/.test(line)
    );
    assert.ok(!notices.some(line => line.includes('(dry-run)')),
      'Live npm publication unexpectedly reported dry-run mode');
    for (const notice of notices) logger.log('%s', notice);

    // Use the direct exact-version endpoint instead of npm view's cached packument.
    // Do not retry publishing, even when registry verification is delayed.
    let observed;
    let status;
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        const metadata = new URL('chvm/' + encodeURIComponent(nextRelease.version), registry);
        metadata.searchParams.set('verification', `${process.env.GITHUB_RUN_ID ?? 'release'}-${attempt + 1}`);
        const response = await fetch(metadata, {
          headers: { 'Cache-Control': 'no-cache' },
          signal: AbortSignal.timeout(5000),
          redirect: 'error',
        });
        status = response.status;
        if (response.ok) {
          const info = await response.json();
          if (info.name === 'chvm' && info.version === nextRelease.version) {
            observed = info.dist?.integrity;
          }
        } else {
          await response.body?.cancel();
        }
      } catch {
        status = 'request failed';
      }
      if (observed !== undefined) break;
      if (attempt < 59) await sleep(5000);
    }
    logger.log('Exact npm version lookup returned %s', status);
    assert.equal(observed, artifact.integrity,
      'Registry integrity unverified: inspect exact npm version and Git tags before any retry');
    logger.log('Published chvm@%s with verified registry integrity (%s)',
      nextRelease.version, artifact.integrity);
    return { name: 'npm package', url: `https://www.npmjs.com/package/chvm/v/${nextRelease.version}` };
  } finally {
    artifacts.delete(nextRelease.version);
  }
}
