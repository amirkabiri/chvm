import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findAppleSiliconTrialPin } from '../src/lib/apple-silicon-trial-pin.js';

test('every reviewed experimental milestone has its own frozen exact pin', () => {
  const revisions = new Set<string>();
  for (let m = 50; m <= 159; m++) {
    const pin = findAppleSiliconTrialPin(`M${m}`);
    if (m >= 93 && m <= 143) {
      assert.equal(
        pin,
        undefined,
        'existing ordinary native row must not be shadowed'
      );
      continue;
    }
    assert.ok(pin, `M${m}`);
    assert.ok(Object.isFrozen(pin));
    assert.equal(pin.milestone, m);
    assert.equal(pin.architecture, m < 92 ? 'x86_64' : 'arm64');
    assert.match(pin.revision, /^[1-9][0-9]{4,8}$/);
    assert.equal(revisions.has(pin.revision), false);
    revisions.add(pin.revision);
    assert.deepEqual(findAppleSiliconTrialPin(pin.revision), pin);
    const row = JSON.parse(pin.stagingPayload);
    assert.equal(row.milestone, m);
    assert.equal(row.pin.name, `${pin.identifier}/chrome-mac.zip`);
    assert.match(row.inventory.sha256, /^[a-f0-9]{64}$/);
    assert.equal(row.inventory.browserExecuted, false);
  }
  assert.equal(revisions.size, 59);
});

test('unknown or approximate selectors cannot pick a different browser', () => {
  for (const selector of [
    '50',
    '050',
    'M050',
    'm50',
    'M49',
    'M160',
    'M50\n',
    '378085 ',
    'latest',
    '50.0.2661.0',
  ]) {
    assert.equal(findAppleSiliconTrialPin(selector), undefined, selector);
  }
});
