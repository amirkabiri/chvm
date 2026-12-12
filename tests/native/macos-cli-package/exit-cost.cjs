'use strict';
// Local measurements only. Keep all network calls denied or mocked as in the
// functional fixture; the latency test never invokes feedback.
require('./offline.cjs');
const { writeSync } = require('node:fs');
const { basename } = require('node:path');
const child = require('node:child_process');

const fd = Number(process.env.CHVM_FIXTURE_EXIT_FD);
if (!Number.isInteger(fd) || fd < 3 || fd > 1024) throw new Error('Invalid fixture receipt descriptor');
const stalled = process.env.CHVM_FIXTURE_EXIT_STALL === '1';
const spawn = child.spawnSync;
const calls = [];
child.spawnSync = function(command, ...args) {
  if (basename(command) !== 'chvm-diagnostics-macos-arm64') return Reflect.apply(spawn, this, [command, ...args]);
  const [argv, options] = args;
  const start = process.hrtime.bigint();
  const inject = stalled && argv[0] === 'write-v1';
  // Same timeout, kill signal and pipes; use an inert sleeping process rather
  // than alter the exact package binary or wait inside an instrumented write.
  const result = Reflect.apply(spawn, this, inject ? ['/bin/sleep', ['2'], options] : [command, ...args]);
  calls.push({
    elapsedNs: Number(process.hrtime.bigint() - start),
    operation: argv[0], timeoutMs: options.timeout,
    status: result.status, error: result.error?.code ?? null, signal: result.signal,
  });
  return result;
};

const emit = process.emit;
let exitMeasured = false;
process.emit = function(event, ...args) {
  if (this !== process || event !== 'exit' || exitMeasured) return Reflect.apply(emit, this, [event, ...args]);
  exitMeasured = true;
  const started = process.hrtime.bigint();
  try {
    // Run the normal callbacks as-is; do not write to disk or a receipt pipe
    // until they have all finished.
    return Reflect.apply(emit, this, [event, ...args]);
  } finally {
    const exitNs = Number(process.hrtime.bigint() - started);
    const receipt = JSON.stringify({ exitNs, calls }) + '\n';
    if (receipt.length > 1024) throw new Error('Fixture receipt exceeded its size bound');
    writeSync(fd, receipt);
  }
};
