import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planFirefoxRemovalFixture } from './firefox-1539-removal-plan.mjs';

const lockResource = 'providers/firefox-mozilla/linux64';
const target = lockResource + '/153.9.0esr';
const marker = target + '/verified-artifact.json';
const fixturePaths = ['.', 'providers', 'providers/firefox-mozilla', lockResource, target, target + '/firefox', marker];
const request = Object.freeze({
  platform: 'linux', arch: 'x64', uid: 1001, provider: 'firefox-mozilla', selector: '153.9.0esr',
});
const markerBytes = '{"schemaVersion":1,"provider":"firefox-mozilla","version":"153.9.0esr",' +
  '"buildId":"20261202012535","platform":"linux64","locale":"en-US",' +
  '"sha256":"59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99"}';
const sentinels = {
  [lockResource + '/153.8.0esr/verified-artifact.json']: 'sibling pin receipt',
  [lockResource + '/launch-profiles/profile-inert/prefs.js']: 'managed profile',
  'providers/chrome-for-testing/linux64/inert': 'another provider',
  'installed.json': 'ordinary Chromium receipt',
  'installs/inert/chrome': 'ordinary Chromium executable',
  '../outside-home-sentinel': 'outside home',
};

function fixture() {
  const files = Object.fromEntries(fixturePaths.map((path, index) => {
    const file = path === marker;
    return [path, {
      kind: file ? 'file' : 'directory', uid: request.uid,
      device: 33, inode: index + 50, mount: 6, changeToken: 10,
      mode: file ? 0o400 : 0o700, links: file ? 1 : 2,
      ...(file && { bytes: markerBytes }),
    }];
  }));
  for (const [path, bytes] of Object.entries(sentinels)) {
    files[path] = { kind: 'out-of-scope-sentinel', bytes };
  }
  return files;
}

function recordReads(files) {
  const observed = [];
  for (const entry of Object.values(files)) Object.freeze(entry);
  Object.freeze(files);
  const snapshot = structuredClone(files);
  return {
    observed,
    read(path) {
      observed.push(path);
      assert.ok(fixturePaths.includes(path), 'Read crossed the intended fixture namespace');
      return files[path];
    },
    unchanged() {
      assert.deepEqual(files, snapshot);
      assert.deepEqual(Object.fromEntries(Object.keys(sentinels).map(path => [path, files[path].bytes])), sentinels);
    },
  };
}

test('plans exactly one receipted Firefox pin and leaves all sentinels unchanged', () => {
  const reader = recordReads(fixture());
  assert.deepEqual(planFirefoxRemovalFixture(request, reader.read), {
    kind: 'read-only-synthetic-plan', selector: '153.9.0esr',
    receipt: marker, target, lockResource,
  });
  assert.deepEqual(reader.observed, [...fixturePaths, ...fixturePaths]);
  reader.unchanged();
});

test('unsupported hosts, selectors and providers are rejected before any read', () => {
  const reader = recordReads(fixture());
  for (const patch of [
    { platform: 'darwin' }, { arch: 'arm64' }, { uid: 0 },
    { provider: 'chromium-snapshot' }, { selector: '153.8.0esr' }, { selector: '153' },
    { selector: 'latest' }, { selector: '../launch-profiles' },
  ]) assert.throws(() => planFirefoxRemovalFixture({ ...request, ...patch }, reader.read), /requires Firefox/);
  assert.deepEqual(reader.observed, []);
  reader.unchanged();
});

test('missing or mismatched receipt never returns a plan', () => {
  const absent = Object.fromEntries(Object.entries(fixture()).filter(([path]) => path !== marker));
  const missingReader = recordReads(absent);
  assert.throws(() => planFirefoxRemovalFixture(request, missingReader.read), /Uncertain fixture identity/);
  missingReader.unchanged();
  for (const bytes of [
    markerBytes.replace('20261202012535', '20261117185949'),
    markerBytes.replace('firefox-mozilla', 'chrome-for-testing'),
    markerBytes.replace('153.9.0esr', '153.8.0esr'),
    markerBytes.replace('linux64', 'win64'),
  ]) {
    const files = fixture();
    files[marker].bytes = bytes;
    const reader = recordReads(files);
    assert.throws(() => planFirefoxRemovalFixture(request, reader.read), /Mismatched fixture receipt/);
    reader.unchanged();
  }
});

test('uncertain fixture ownership, object and mount identity refuse to plan', () => {
  for (const [path, change] of [
    [target, { uid: 1002 }], [target, { kind: 'unknown' }],
    [target, { inode: undefined }], [target, { mode: 0o770 }],
    [target + '/firefox', { mount: undefined }],
    [target + '/firefox', { mount: 7 }],
    [target + '/firefox', { inode: 54 }],
    [marker, { links: 2 }],
  ]) {
    const files = fixture();
    Object.assign(files[path], change);
    const reader = recordReads(files);
    assert.throws(() => planFirefoxRemovalFixture(request, reader.read), /Uncertain fixture identity/);
    reader.unchanged();
  }
});

test('a changed observation is refused rather than issuing a plan', () => {
  const reader = recordReads(fixture());
  let targetReads = 0;
  assert.throws(() => planFirefoxRemovalFixture(request, path => {
    const entry = reader.read(path);
    if (path === target && ++targetReads === 2) return { ...entry, inode: entry.inode + 100 };
    return entry;
  }), /changed between observations/);
  assert.equal(targetReads, 2);
  reader.unchanged();
});
