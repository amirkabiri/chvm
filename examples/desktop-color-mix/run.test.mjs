import assert from 'node:assert/strict';
import { test } from 'node:test';
import { childFailureMessage, summarize } from './run.mjs';

const host = 'win32-x64';
const literal = 'rgb(128, 144, 160)';
const unstyled = 'rgba(0, 0, 0, 0)';
const mixed = 'color(srgb 0.562745 0.62549 0.688235)';
const resultRows = [
  {
    host, packageVersion: '1.8.7', revision: '1465706', executableArch: ['x64'],
    observed: {
      fullVersion: '138.0.7204.0', layoutWidth: 120, hints: { local: 'C:\\private' },
      colors: { supported: true, modern: mixed, fallback: mixed, literal, unstyled },
    },
  },
  {
    host, packageVersion: '1.8.7', revision: '1048383', executableArch: ['x64'],
    observed: {
      fullVersion: '108.0.5306.0', layoutWidth: 120,
      colors: { supported: false, modern: unstyled, fallback: literal, literal, unstyled },
    },
  },
];
const stdout = rows => rows.map(row => 'A non-result harness line\n' + JSON.stringify(row, null, 2)).join('\r\n');

test('emits only the allowlisted observations in stable order', () => {
  const result = summarize(stdout(resultRows), host, 'x64');
  assert.deepEqual(result, [
    { host, chvm: '1.8.7', revision: '1048383', chromium: '108.0.5306.0', layoutWidth: 120,
      colorMixSupported: false, modern: unstyled, fallback: literal },
    { host, chvm: '1.8.7', revision: '1465706', chromium: '138.0.7204.0', layoutWidth: 120,
      colorMixSupported: true, modern: mixed, fallback: mixed },
  ]);
  assert.ok(!JSON.stringify(result).includes('private'));
});

test('rejects duplicate, incomplete or wrong pin/host/package evidence', () => {
  assert.throws(() => summarize(stdout([resultRows[0], resultRows[0]]), host, 'x64'));
  assert.throws(() => summarize(stdout(resultRows.slice(0, 1)) + '\n{', host, 'x64'));
  assert.throws(() => summarize(stdout(resultRows), 'darwin-arm64', 'x64'));
  assert.throws(() => summarize(stdout(resultRows), host, 'arm64'));
  assert.throws(() => summarize(stdout([{ ...resultRows[0], packageVersion: '1.8.6' }, resultRows[1]]), host, 'x64'));
});

test('rejects wrong or non-color observations', () => {
  const rows = structuredClone(resultRows);
  rows[1].observed.colors.modern = 'url(C:/user/a)';
  assert.throws(() => summarize(stdout(rows), host, 'x64'));
  rows[1].observed.colors.modern = literal;
  assert.throws(() => summarize(stdout(rows), host, 'x64'));
});

test('summarizes known phases and emits no raw child output', () => {
  const phases = ['setup', 'catalog', 'install', 'executable', 'local-render', 'evidence'];
  const labels = ['runner setup', 'catalog lookup', 'download or installation',
    'executable verification', 'local page render', 'result recording'];
  for (const [i, phase] of phases.entries()) {
    assert.equal(childFailureMessage('private/path?token=secret\r\nchvm-desktop-phase-v1 1048383 ' + phase),
      'Comparison failed (revision 1048383: ' + labels[i] + ').');
  }
  assert.equal(childFailureMessage('chvm-desktop-phase-v1 1465706 local-render\nchvm-desktop-phase-v1 1048383 catalog\n'),
    'Comparison failed (revision 1048383: catalog lookup; revision 1465706: local page render).');
});

test('refuses malformed, ambiguous, oversized or unrecognized child reports', () => {
  for (const input of [undefined, {}, 'untrusted message',
    'chvm-desktop-phase-v1 987000 install',
    'chvm-desktop-phase-v1 1048383 /private',
    'chvm-desktop-phase-v1 1048383 install /private',
    'chvm-desktop-phase-v1 1048383 install\nchvm-desktop-phase-v1 1048383 setup',
    'x'.repeat(64 * 1024) + '\nchvm-desktop-phase-v1 1048383 install']) {
    assert.equal(childFailureMessage(input), 'Comparison could not run both snapshots.');
  }
});
