'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { spawnSync } = require('node:child_process');

const installed = process.argv[2];
const shim = process.argv[3];
const { run } = require(path.join(installed, 'bridge.cjs'));
const root = fs.mkdtempSync(path.join(os.homedir(), 'chvm-mac-package.'));
try {
  const home = path.join(root, '.chvm-synthetic');
  fs.mkdirSync(home, { mode: 0o700 });
  const shimResult = spawnSync(shim, [home, 'first'], {encoding: 'utf8', timeout: 3000});
  assert.equal(shimResult.status, 0);
  const history = path.join(home, 'command-diagnostics', 'history');
  assert.equal(fs.readFileSync(history, 'utf8'), 'synthetic-first\n');
  assert.equal(fs.statSync(history).mode & 0o777, 0o600);
  const sample = name => {
    const start = performance.now();
    assert.equal(run(home, name), true);
    return performance.now() - start;
  };
  const firstMs = sample('second');
  const warm = Array.from({ length: 60 }, (_, i) => sample(i % 2 ? 'second' : 'first'));
  assert.equal(fs.readFileSync(history, 'utf8'), 'synthetic-second\n');
  warm.sort((a, b) => a - b);
  const p95 = warm[Math.ceil(warm.length * 0.95) - 1];
  console.log('Verified installed signed fixture and exact record bytes.');
  console.log(JSON.stringify({ firstBridgeMs: +firstMs.toFixed(2), samples: warm.length, bridgeP95Ms: +p95.toFixed(2) }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
