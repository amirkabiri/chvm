import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withAppleSiliconPreview, appleSiliconHostPin, appleSiliconHostPreviewEnabled, catalogRowsNewestFirst } from '../src/lib/apple-silicon-host-catalog.js';
import { resolveVersion } from '../src/lib/chromium-selector.js';

test('normal Apple Silicon selectors cover all reviewed milestones with an empty cache', () => {
  const entries = withAppleSiliconPreview([], true);
  assert.deepEqual(entries.map(entry => Number(entry.version.split('.')[0])),
    Array.from({ length: 110 }, (_, index) => 159 - index));
  const first = resolveVersion('50', entries);
  assert.equal(first?.version, '50.0.2661.0');
  assert.equal(first?.chromium_main_branch_position, 378085);
  assert.equal(appleSiliconHostPin('50.0.2661.0', '378085')?.architecture, 'x86_64');
  assert.equal(appleSiliconHostPin('92.0.4506.0', '882387')?.architecture, 'arm64');
  assert.equal(appleSiliconHostPin('50.0.2661.0', '882387'), undefined);
});

test('keeps existing ordinary catalog labels and other platforms unchanged', () => {
  const cached = [{ version: '138.0.7204.185', channel: 'Stable', chromium_main_branch_position: 1465706 }];
  assert.equal(withAppleSiliconPreview(cached, false), cached);
  const entries = withAppleSiliconPreview(cached, true);
  assert.equal(entries.length, 110);
  assert.equal(resolveVersion('138', entries), cached[0]);
  assert.equal(cached.length, 1);
});

test('ordinary versions require exact opt-in, and non-Apple hosts never enable the overlay', () => {
  const beta = '1.12.1-beta.pr316.g' + 'a'.repeat(40);
  assert.equal(appleSiliconHostPreviewEnabled(true, beta), true);
  assert.equal(appleSiliconHostPreviewEnabled(false, beta), false);
  assert.equal(appleSiliconHostPreviewEnabled(true, '1.16.3'), false);
  assert.equal(appleSiliconHostPreviewEnabled(true, '1.16.3-beta'), false);
  assert.equal(appleSiliconHostPreviewEnabled(true, '1.17.0', '1'), true);
  assert.equal(appleSiliconHostPreviewEnabled(true, '1.17.0', 'true'), false);
  assert.equal(appleSiliconHostPreviewEnabled(false, '1.17.0', '1'), false);
  assert.equal(appleSiliconHostPreviewEnabled(true, '1.17.0', '', true), true);
  assert.equal(appleSiliconHostPreviewEnabled(true, beta, '', false), false);
  assert.equal(appleSiliconHostPreviewEnabled(true, beta, '1', false), true);
  assert.equal(appleSiliconHostPreviewEnabled(true, beta, '0', true), false);
  assert.equal(appleSiliconHostPreviewEnabled(false, beta, '', true), false);
});

test('Newest-first display leaves Preview distinct from Stable and does not reorder the underlying catalog', () => {
  const newer = { version: '143.0.7448.0', channel: 'Canary', chromium_main_branch_position: 1524024 };
  const stable = { version: '138.0.7204.185', channel: 'Stable', chromium_main_branch_position: 1465706 };
  const rows = withAppleSiliconPreview([newer, stable], true);
  const original = [...rows];
  const latest = resolveVersion('latest', rows);
  const oldest = resolveVersion('oldest', rows);
  const exact = resolveVersion('1465706', rows);
  const display = catalogRowsNewestFirst(rows);
  assert.equal(display[0].version, '159.0.8154.0');
  assert.ok(display.indexOf(newer) < display.indexOf(stable));
  assert.equal(display.find(row => row.version === '80.0.3987.0')?.channel, 'Preview');
  assert.equal(display.find(row => row.version === '50.0.2661.0')?.channel, 'Preview');
  assert.deepEqual(rows, original);
  assert.equal(resolveVersion('latest', rows), latest);
  assert.equal(resolveVersion('oldest', rows), oldest);
  assert.equal(resolveVersion('1465706', rows), exact);
});
