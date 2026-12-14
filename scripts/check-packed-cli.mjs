import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { macDiagnosticsMember } from './release/mac-diagnostics-artifact.mjs';

const script = fileURLToPath(import.meta.url);
const repo = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const scratch = mkdtempSync(join(tmpdir(), 'chvm-packed-'));
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const parse = output => JSON.parse(output.trim());

try {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli && npmCli.endsWith('npm-cli.js'), 'Run with npm run test:pack');
  const config = join(scratch, 'npmrc');
  writeFileSync(config, '');
  const npm = (args, cwd, extraEnv = {}) =>
    execFileSync(process.execPath, [npmCli, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        npm_config_userconfig: config,
        npm_config_cache: join(scratch, 'npm-cache'),
        NO_COLOR: '1',
        ...extraEnv,
      },
    });

  if (args.length === 0) {
    // Presubmit builds an artifact once, then exercises the same path as release CI.
    const source = readJson(join(repo, 'package.json'));
    const packed = parse(npm(['pack', '--offline', '--ignore-scripts', '--json',
      '--pack-destination', scratch], repo));
    assert.equal(packed.length, 1);
    const [candidate] = packed;
    assert.equal(candidate.name, 'chvm');
    assert.equal(candidate.version, source.version);
    assert.equal(candidate.filename, `chvm-${source.version}.tgz`);

    const supplied = join(scratch, 'release candidate.tgz');
    copyFileSync(join(scratch, candidate.filename), supplied);
    const runVerifier = integrity => execFileSync(
      process.execPath, [script, supplied, source.version, integrity],
      { cwd: scratch, encoding: 'utf8', timeout: 120_000 }
    );
    const changed = join(scratch, 'changed candidate.tgz');
    copyFileSync(supplied, changed);
    appendFileSync(changed, ' changed');
    const negative = spawnSync(process.execPath,
      [script, changed, source.version, candidate.integrity],
      { cwd: scratch, encoding: 'utf8', timeout: 120_000 }
    );
    assert.ifError(negative.error);
    assert.equal(negative.status, 1, 'Verifier must reject modified package bytes');
    assert.match(negative.stderr, /Candidate SHA-512 does not match/);
    console.log('Rejected a release candidate with a mismatched SHA-512.');
    // A new native member must not become admissible just because the new tar
    // has a matching digest. This fixture contains text only and is never installed.
    const fixture = join(scratch, 'unlisted member fixture');
    const fixtureDist = join(fixture, 'dist');
    mkdirSync(fixtureDist, { recursive: true });
    writeFileSync(join(fixture, 'package.json'), JSON.stringify({
      name: 'chvm', version: source.version, bin: { chvm: 'dist/cli.cjs' },
      files: ['dist/cli.cjs', 'dist/unlisted-helper.exe', 'README.md', 'CHANGELOG.md'],
    }));
    writeFileSync(join(fixture, 'README.md'), 'Inert member contract fixture\n');
    writeFileSync(join(fixture, 'CHANGELOG.md'), 'Inert member contract fixture\n');
    writeFileSync(join(fixtureDist, 'cli.cjs'), 'throw new Error("Fixture CLI must not run");\n');
    writeFileSync(join(fixtureDist, 'unlisted-helper.exe'), 'Inert text, not a Windows binary.\n');
    const staged = parse(npm(['pack', '--offline', '--ignore-scripts', '--json',
      '--pack-destination', fixture], fixture));
    assert.equal(staged.length, 1);
    const unexpected = spawnSync(process.execPath,
      [script, join(fixture, staged[0].filename), source.version, staged[0].integrity],
      { cwd: scratch, encoding: 'utf8', timeout: 120_000 }
    );
    assert.ifError(unexpected.error);
    assert.equal(unexpected.status, 1, 'Verifier must reject unlisted package members');
    assert.match(unexpected.stderr, /Unexpected package file: dist\/unlisted-helper\.exe/);
    console.log('Rejected a correctly hashed package with an unlisted native member.');
    process.stdout.write(runVerifier(candidate.integrity));
  } else {
    const nativeOption = args.length === 5 && args[3] === '--mac-diagnostics-sha256'
      && /^[a-f0-9]{64}$/.test(args[4]);
    assert.ok(args.length === 3 || nativeOption,
      'Usage: npm run test:pack -- <tarball> <expected version> <sha512 integrity> [--mac-diagnostics-sha256 <hex>]');
    const [path, expectedVersion, expectedIntegrity, , nativeHash] = args;
    const tarballPath = resolve(path);
    const digest = createHash('sha512').update(readFileSync(tarballPath)).digest('base64');
    assert.equal(`sha512-${digest}`, expectedIntegrity,
      'Candidate SHA-512 does not match the expected release artifact');

    // Inspect the supplied file without packing a source tree or running scripts.
    const packed = parse(npm(['pack', '--dry-run', '--offline', '--ignore-scripts',
      '--json', tarballPath], scratch));
    assert.equal(packed.length, 1);
    const [tarball] = packed;
    assert.equal(tarball.name, 'chvm');
    assert.equal(tarball.version, expectedVersion);
    assert.equal(tarball.integrity, expectedIntegrity, 'npm inspected different tarball bytes');
    const required = ['package.json', 'dist/cli.cjs', 'README.md', 'CHANGELOG.md'];
    if (nativeHash) required.push(macDiagnosticsMember);
    const allowed = new Set([...required, 'LICENSE', 'LICENSE.md', 'LICENSE.txt']);
    const members = tarball.files.map(file => file.path);
    for (const file of required) assert.ok(members.includes(file), `Missing package file: ${file}`);
    for (const file of members) assert.ok(allowed.has(file), `Unexpected package file: ${file}`);
    if (nativeHash) {
      assert.equal(members.filter(file => file === macDiagnosticsMember).length, 1,
        'Native package member must appear exactly once');
    }

    for (const label of ['consumer', 'consumer with spaces']) {
      const consumer = join(scratch, label);
      mkdirSync(consumer);
      writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true }));
      npm(
        ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
          '--no-save', '--no-package-lock', tarballPath],
        consumer
      );

      const installed = join(consumer, 'node_modules', 'chvm');
      const manifest = readJson(join(installed, 'package.json'));
      assert.equal(manifest.name, 'chvm');
      assert.equal(manifest.version, expectedVersion);
      assert.ok(['dist/cli.cjs', './dist/cli.cjs'].includes(manifest.bin?.chvm), 'Unexpected chvm bin target');
      assert.ok(existsSync(join(installed, 'dist', 'cli.cjs')), 'Missing installed CLI');
      if (nativeHash) {
        assert.equal(manifest.private, true, 'Expected a private native rehearsal package');
        assert.ok(Array.isArray(manifest.files));
        assert.equal(manifest.files.filter(file => file === macDiagnosticsMember).length, 1,
          'Package manifest did not authorize the native member');
        const nativePath = join(installed, macDiagnosticsMember);
        const st = lstatSync(nativePath);
        assert.ok(st.isFile() && st.nlink === 1 && st.size >= 48 && st.size <= 128 * 1024,
          'Unexpected installed native helper type or size');
        if (process.platform !== 'win32') {
          assert.equal(st.mode & 0o7777, 0o755, 'Unexpected installed native helper mode');
        }
        assert.equal(createHash('sha256').update(readFileSync(nativePath)).digest('hex'), nativeHash,
          'Installed native helper disagrees with the expected SHA-256');
      }
      const shim = process.platform === 'win32' ? 'chvm.cmd' : 'chvm';
      assert.ok(existsSync(join(consumer, 'node_modules', '.bin', shim)), 'Missing npm bin shim');

      const home = join(consumer, 'isolated browser home');
      const run = (...args) =>
        npm(['exec', '--offline', '--yes=false', '--', 'chvm', ...args], consumer, { CHVM_HOME: home });
      assert.equal(run('--version').trim(), expectedVersion);
      assert.match(run('--help'), /Usage: chvm/);
      const listing = parse(run('ls', '--json'));
      const universalStablePreview = expectedVersion === '1.12.1-beta.pr369.g03b30381a2d19dfbdba80727f4a3d5da98b3e96e';
      const reviewedMacHostBeta = process.platform === 'darwin' && process.arch === 'arm64' &&
        (universalStablePreview || [
          '1.12.1-beta.pr316.g036f2d1bc87d8b1a8b9ff6ec51eef277e2f9367c',
          '1.12.1-beta.pr358.ga0ed85552f0ac3271a5a5533614be943e4114e63',
        ].includes(expectedVersion));
      if (reviewedMacHostBeta) {
        // The reviewed host beta embeds a catalog even when its local cache is empty.
        assert.deepEqual(Object.keys(listing).sort(), ['available', 'installed']);
        assert.deepEqual(listing.installed, {});
        assert.ok(Array.isArray(listing.available));
        assert.equal(listing.available.length, 110);
        for (const [index, entry] of listing.available.entries()) {
          assert.deepEqual(Object.keys(entry).sort(),
            ['appleSiliconPreview', 'channel', 'chromium_main_branch_position', 'version']);
          assert.match(entry.version, /^\d+(?:\.\d+){3}$/);
          assert.equal(Number(entry.version.split('.')[0]), 159 - index);
          assert.equal(entry.appleSiliconPreview, true);
          assert.equal(entry.channel, 'Preview');
          assert.ok(Number.isSafeInteger(entry.chromium_main_branch_position));
          assert.ok(entry.chromium_main_branch_position > 0);
        }
        for (const [index, version, revision] of [[109, '50.0.2661.0', 378085], [79, '80.0.3987.0', 722274], [67, '92.0.4506.0', 882387]]) {
          assert.equal(listing.available[index].version, version);
          assert.equal(listing.available[index].chromium_main_branch_position, revision);
        }
      } else {
        assert.deepEqual(listing, { available: [], installed: {} });
      }
      if (universalStablePreview) {
        const sample = [
          { version: '158.0.8127.0', channel: 'Canary', chromium_main_branch_position: 1696100 },
          { version: '158.0.8127.107', channel: 'Stable', chromium_main_branch_position: 1697500 },
          { version: '143.0.7448.0', channel: 'Canary', chromium_main_branch_position: 1524024 },
          { version: '92.0.4515.159', channel: 'Stable', chromium_main_branch_position: 882387 },
        ];
        writeFileSync(join(home, 'available.json'), JSON.stringify(sample));
        const rows = run('ls').split(/\r?\n/).map(row => row.split(/\s+/)[0]);
        assert.deepEqual(rows.filter(row => sample.some(entry => entry.version === row)),
          [sample[1], sample[3], sample[0], sample[2]].map(entry => entry.version));
        const cached = parse(run('ls', '--json')).available;
        if (!reviewedMacHostBeta) assert.deepEqual(cached, sample);
        for (const entry of sample) assert.deepEqual(cached.find(row => row.version === entry.version), entry);
      }
      if (process.env.CHVM_CHECK_PACKED_UPDATE_CONTRACT === '1' && label === 'consumer with spaces') {
        const { checkPackedUpdateContract } = await import('./check-packed-update-contract.mjs');
        checkPackedUpdateContract(installed, scratch);
      }
      console.log(`Verified installed chvm@${expectedVersion} in ${label}`);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
