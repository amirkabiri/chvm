import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withAppleSiliconPreview, appleSiliconHostPin, appleSiliconHostPreviewEnabled, catalogRowsNewestFirst } from '../src/lib/apple-silicon-host-catalog.js';
import { resolveVersion } from '../src/lib/chromium-selector.js';
import { prepareVersionToOpen } from '../src/lib/prepare-open.js';
import { withExactAppleSiliconAlternate, assertExactAppleSiliconAlternateSelection, withoutAppleSiliconAlternateReceipts } from '../src/lib/apple-silicon-host-catalog.js';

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

test('the M80 alternate is exact, EAP-gated, and does not replace ordinary defaults', async () => {
  const label = '80.0.3971.0';
  const revision = '716094';
  const ordinary = withAppleSiliconPreview([], true);
  const alternate = withExactAppleSiliconAlternate(ordinary, true, label, true);
  assert.equal(resolveVersion(label, alternate)?.chromium_main_branch_position, Number(revision));
  assert.equal(appleSiliconHostPin(label, revision)?.architecture, 'x86_64');
  for (const query of ['80', '80.0', '716094', 'latest', 'oldest']) {
    assert.equal(withExactAppleSiliconAlternate(ordinary, true, query, true), ordinary);
  }
  assert.equal(resolveVersion('80', ordinary)?.version, '80.0.3987.0');
  assert.equal(withExactAppleSiliconAlternate(ordinary, true, label, false), ordinary);
  assert.equal(resolveVersion(label, ordinary), null);
  const contaminated = [...alternate];
  assert.deepEqual(withExactAppleSiliconAlternate(contaminated, true, '80', true), ordinary);
  assert.equal(withExactAppleSiliconAlternate(contaminated, false, '80', true), contaminated);

  const installed = {
    [label]: { revision, path: '/private/synthetic/alternate' },
    '80.0.3987.0': { revision: '722274', path: '/private/synthetic/default' },
  };
  const impossible = async () => { throw new Error('must not install or launch'); };
  const normalReceipt = withoutAppleSiliconAlternateReceipts(installed, true, '80');
  assert.deepEqual(normalReceipt, { '80.0.3987.0': installed['80.0.3987.0'] });
  assert.equal(withoutAppleSiliconAlternateReceipts(installed, true, label), installed);
  const selectedDefault = await prepareVersionToOpen('80', normalReceipt, async () => ordinary, impossible);
  assert.deepEqual(selectedDefault, { version: '80.0.3987.0', revision: '722274' });
  const installedAlternate = await prepareVersionToOpen(revision, installed, async () => ordinary, impossible);
  assert.throws(() => assertExactAppleSiliconAlternateSelection(
    revision, installedAlternate.version, installedAlternate.revision, true));
  assert.throws(() => assertExactAppleSiliconAlternateSelection(label, label, revision, false));
  assert.throws(() => assertExactAppleSiliconAlternateSelection(label, label, '722274', true));
  assert.throws(() => assertExactAppleSiliconAlternateSelection(label, '80.0.3987.0', revision, true));
  assert.doesNotThrow(() => assertExactAppleSiliconAlternateSelection(label, label, revision, true));
});
