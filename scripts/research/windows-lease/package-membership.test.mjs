import assert from 'node:assert/strict';
import test from 'node:test';

// Research fixture only. The inputs are already-normalized metadata rows, not
// archive bytes. Nothing here reads, parses, extracts, loads, or admits a tar.
const ordinaryNames = Object.freeze([
  'package/package.json',
  'package/README.md',
  'package/CHANGELOG.md',
  'package/LICENSE',
  'package/dist/cli.cjs',
]);
const syntheticWindowsNames = Object.freeze([
  ...ordinaryNames,
  'package/dist/chvm-storage-win32-x64.exe',
]);

function assertFixtureMembers(contract, rows) {
  assert.ok(contract === 'ordinary' || contract === 'synthetic-windows',
    'Unknown fixture contract');
  const allowed = new Set(contract === 'ordinary' ? ordinaryNames : syntheticWindowsNames);
  const seen = new Set();
  for (const { name, kind } of rows) {
    assert.ok(allowed.has(name), 'Unexpected fixture member');
    assert.equal(kind, 'regular', 'Fixture member must be regular');
    assert.ok(!seen.has(name), 'Duplicate fixture member');
    seen.add(name);
  }
  assert.equal(seen.size, allowed.size, 'Missing fixture member');
}

const regular = name => Object.freeze({ name, kind: 'regular' });
const ordinary = Object.freeze([
  regular('package/LICENSE'),
  regular('package/dist/cli.cjs'),
  regular('package/package.json'),
  regular('package/CHANGELOG.md'),
  regular('package/README.md'),
]);
const helper = regular('package/dist/chvm-storage-win32-x64.exe');
const synthetic = Object.freeze([helper, ...ordinary]);

test('ordinary accepts the five exact regular members in any order', () => {
  assert.doesNotThrow(() => assertFixtureMembers('ordinary', ordinary));
  assert.doesNotThrow(() => assertFixtureMembers('ordinary', [...ordinary].reverse()));
});

test('explicit synthetic-Windows accepts the six exact regular members', () => {
  assert.doesNotThrow(() => assertFixtureMembers('synthetic-windows', synthetic));
  assert.doesNotThrow(() => assertFixtureMembers('synthetic-windows', [...synthetic].reverse()));
});

test('ordinary refuses the fixed synthetic helper rather than inferring a mode', () => {
  assert.throws(() => assertFixtureMembers('ordinary', synthetic), /Unexpected fixture member/);
});

test('ordinary refuses a wrong-name substitution even with the right count', () => {
  assert.throws(() => assertFixtureMembers('ordinary', [
    regular('package/LICENSE.md'), ...ordinary.slice(1),
  ]), /Unexpected fixture member/);
});

test('synthetic-Windows refuses wrong helper name, case and prefix at the right count', () => {
  for (const name of [
    'package/dist/chvm-storage-win32-arm64.exe',
    'package/dist/CHVM-storage-win32-x64.exe',
    'package/dist/./chvm-storage-win32-x64.exe',
    'dist/chvm-storage-win32-x64.exe',
  ]) {
    assert.throws(() => assertFixtureMembers('synthetic-windows', [
      regular(name), ...ordinary,
    ]), /Unexpected fixture member/);
  }
});

test('both contracts refuse a duplicate that hides an absent required member', () => {
  assert.throws(() => assertFixtureMembers('ordinary', [
    ordinary[1], ...ordinary.slice(1),
  ]), /Duplicate fixture member/);
  assert.throws(() => assertFixtureMembers('synthetic-windows', [
    helper, helper, ...ordinary.slice(1),
  ]), /Duplicate fixture member/);
});

test('both contracts refuse missing members', () => {
  assert.throws(() => assertFixtureMembers('ordinary', ordinary.slice(1)),
    /Missing fixture member/);
  assert.throws(() => assertFixtureMembers('synthetic-windows', ordinary),
    /Missing fixture member/);
});

test('regular-member kinds are required in ordinary and synthetic lists', () => {
  assert.throws(() => assertFixtureMembers('ordinary', [
    { ...ordinary[0], kind: 'directory' }, ...ordinary.slice(1),
  ]), /Fixture member must be regular/);
  for (const kind of ['symlink', 'hardlink']) {
    assert.throws(() => assertFixtureMembers('synthetic-windows', [
      { ...helper, kind }, ...ordinary,
    ]), /Fixture member must be regular/);
  }
});

test('omitted or unknown contract does not fall back to either list', () => {
  for (const contract of [undefined, 'windows', 'auto']) {
    assert.throws(() => assertFixtureMembers(contract, synthetic), /Unknown fixture contract/);
  }
});
