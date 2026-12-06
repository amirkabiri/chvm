import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strictCanvasRepro } from './strict-canvas-repro.mjs';

const cases = [
  ['first', '156.0.8078.80', 'fallback'],
  ['first', '158.0.8127.107', 'drawable'],
  ['replay', '156.0.8078.80', 'fallback'],
  ['replay', '158.0.8127.107', 'drawable'],
];
const evidence = cases.map(([phase, browserVersion, mode]) => ({
  phase, runner: 'playwright', chvmVersion: '1.8.0', browserVersion, mode, layoutWidth: 137, postCount: 1,
}));
const report = (rows = evidence) => ['runner output', '{"phase":"install"}', ...rows.map(row => JSON.stringify(row))].join('\r\n');

test('applies a single requirement to the two proven observations, including replays', async () => {
  const rows = await strictCanvasRepro(async () => report());
  assert.deepEqual(rows, cases.map(([phase, browserVersion, observedMode]) => ({
    phase, browserVersion, chvmVersion: '1.8.0',
    requirement: 'native-html-in-canvas', observedMode,
    outcome: observedMode === 'drawable' ? 'pass' : 'fail',
    reason: observedMode === 'drawable' ? 'native-draw' : 'missing-native-draw',
  })));
});

test('rejects a failed harness even if all expected-looking rows were printed', async () => {
  const failed = Object.assign(new Error('simulated launch failure'), { stdout: report() });
  await assert.rejects(strictCanvasRepro(async () => { throw failed; }), /evidence run failed/);
});

test('rejects missing, duplicate and malformed rows', async () => {
  await assert.rejects(strictCanvasRepro(async () => report(evidence.slice(1))), /Missing/);
  await assert.rejects(strictCanvasRepro(async () => report([...evidence, evidence[0]])), /Duplicate/);
  await assert.rejects(strictCanvasRepro(async () => report() + '\n{"phase":'), /Malformed/);
});

test('rejects changed observations, identity or interaction instead of counting them as product failures', async () => {
  for (const changed of [
    { mode: 'drawable' }, { mode: 'broken' }, { browserVersion: '155.0.0.1' }, { chvmVersion: '1.8.1' },
    { layoutWidth: 0 }, { postCount: 0 }, { runner: 'cypress' },
  ]) {
    await assert.rejects(strictCanvasRepro(async () => report([{ ...evidence[0], ...changed }, ...evidence.slice(1)])), /Unexpected/);
  }
});
