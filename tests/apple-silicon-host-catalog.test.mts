import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withAppleSiliconPreview, appleSiliconHostPin } from '../src/lib/apple-silicon-host-catalog.js';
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
