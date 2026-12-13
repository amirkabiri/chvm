import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const packageVersion = '1.8.7';
const example = fileURLToPath(new URL('.', import.meta.url));
const supported = {
  'darwin-arm64': 'ARM64',
  'win32-x64': 'X64',
};
const expected = [
  { revision: '1048383', fullVersion: '108.0.5306.0', supported: false },
  { revision: '1465706', fullVersion: '138.0.7204.0', supported: true },
];

function evidenceRecords(stdout) {
  const records = [];
  let json;
  for (const line of stdout.split(/\r?\n/)) {
    if (line === '{' && json === undefined) json = [];
    if (json === undefined) continue;
    json.push(line);
    if (line === '}') {
      records.push(JSON.parse(json.join('\n')));
      json = undefined;
    }
  }
  assert.equal(json, undefined, 'Incomplete browser evidence');
  assert.equal(records.length, expected.length, 'Expected exactly two browser results');
  return records;
}

export function summarize(stdout, host, arch) {
  const records = evidenceRecords(stdout);
  return expected.map(({ revision, fullVersion, supported }) => {
    const matching = records.filter(row => row.revision === revision);
    assert.equal(matching.length, 1, 'Expected one result for the exact revision');
    const [{ host: observedHost, packageVersion: version, executableArch, observed }] = matching;
    assert.equal(observedHost, host, 'Unexpected desktop target');
    assert.equal(version, packageVersion, 'Unexpected chvm version');
    assert.ok(executableArch.includes(arch), 'Unexpected executable architecture');
    assert.equal(observed.fullVersion, fullVersion, 'Unexpected Chromium version');
    assert.equal(observed.layoutWidth, 120, 'Loopback layout check failed');
    assert.equal(observed.colors.supported, supported, 'Unexpected color-mix support');
    const safeColor = /^(?:rgba?|color)\([a-z0-9 +.,/%-]+\)$/i;
    const { modern, fallback, literal, unstyled } = observed.colors;
    assert.ok([modern, fallback, literal, unstyled].every(x => typeof x === 'string' && safeColor.test(x)),
      'Unexpected computed color format');
    assert.notEqual(literal, unstyled);
    if (supported) {
      assert.equal(modern, fallback);
      assert.notEqual(modern, literal);
      assert.notEqual(modern, unstyled);
    } else {
      assert.equal(modern, unstyled);
      assert.equal(fallback, literal);
    }
    return { host, chvm: version, revision, chromium: fullVersion, layoutWidth: 120, colorMixSupported: supported,
      modern, fallback };
  });
}

// Never forward child error text: paths, output, and connection details can be private.
export function childFailureMessage(stderr) {
  const generic = 'Comparison could not run both snapshots.';
  if (typeof stderr !== 'string' || Buffer.byteLength(stderr) > 64 * 1024) return generic;
  const labels = {
    setup: 'runner setup', catalog: 'catalog lookup', install: 'download or installation',
    executable: 'executable verification', 'local-render': 'local page render', evidence: 'result recording',
  };
  const failures = new Map();
  for (const line of stderr.split(/\r?\n/)) {
    if (!line.startsWith('chvm-desktop-phase-v1 ')) continue;
    const match = /^chvm-desktop-phase-v1 (1048383|1465706) ([a-z-]+)$/.exec(line);
    if (!match || !Object.hasOwn(labels, match[2]) || failures.has(match[1])) return generic;
    failures.set(match[1], labels[match[2]]);
  }
  const details = expected.filter(({revision}) => failures.has(revision))
    .map(({revision}) => `revision ${revision}: ${failures.get(revision)}`);
  return details.length ? 'Comparison failed (' + details.join('; ') + ').' : generic;
}

async function compare() {
  const host = process.platform + '-' + process.arch;
  if (!Object.hasOwn(supported, host) || process.env.PROCESSOR_ARCHITEW6432?.toUpperCase() === 'ARM64') {
    throw new Error('Use Apple Silicon macOS with arm64 Node, or Windows x64 with x64 Node.');
  }
  if (process.versions.node.split('.')[0] !== '22') throw new Error('Use Node.js 22 for this example.');

  const packageDir = join(example, 'node_modules', 'chvm');
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
  } catch {
    throw new Error('Install the pinned package first with npm ci --ignore-scripts.');
  }
  if (manifest.name !== 'chvm' || manifest.version !== packageVersion) {
    throw new Error('The installed package is not the expected chvm 1.8.7.');
  }
  // Use the runner's writable temp area when provided (especially on Windows).
  let scratch;
  try {
    scratch = await mkdtemp(join(resolve(process.env.RUNNER_TEMP || tmpdir()), 'chvm desktop compare '));
  } catch {
    throw new Error('Could not create a temporary directory for browser testing.');
  }
  let results;
  try {
    // Reuse the existing harness with freshly owned state. Do not inherit a
    // CI summary path that could write outside this disposable example.
    const env = { ...process.env, RUNNER_ARCH: supported[host], RUNNER_TEMP: scratch, CHVM_DESKTOP_PHASE_REPORT: '1' };
    delete env.GITHUB_STEP_SUMMARY;
    delete env.CHVM_HOME;
    delete env.NODE_OPTIONS;
    console.error('Checking two snapshots. Browser downloads may take a few minutes.');
    let stdout;
    try {
      ({ stdout } = await promisify(execFile)(process.execPath, [
        join(example, 'scripts', 'check-native-chromium.mjs'), packageDir,
      ], { cwd: example, env, windowsHide: true, maxBuffer: 256 * 1024 }));
    } catch (error) {
      throw new Error(childFailureMessage(error?.stderr));
    }
    try {
      results = summarize(stdout, host, process.arch);
    } catch {
      throw new Error('Comparison output did not verify both exact snapshots.');
    }
  } finally {
    try {
      await rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
    } catch {
      throw new Error('Could not clean up the temporary browser comparison.');
    }
  }
  for (const result of results) console.log(JSON.stringify(result));
}

if (process.argv[1] && pathToFileURL(realpathSync(resolve(process.argv[1]))).href === import.meta.url) {
  try {
    await compare();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
