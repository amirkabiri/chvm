'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { describe } = require('./classify-helper.cjs');

test('fixture status distinguishes timeout, helper exit, signals and spawn errors', () => {
  const accepted = { status: 0, stdout: Buffer.alloc(0) };
  for (const [fixture, expected] of [
    [accepted, 'accepted'],
    [{ ...accepted, stdout: Buffer.from('fixture') }, 'invalid-helper-output'],
    [{ ...accepted, status: 2 }, 'input-or-host-refused'],
    [{ ...accepted, status: 4 }, 'storage-or-lock-refused'],
    [{ ...accepted, status: 97 }, 'other-helper-exit'],
    [{ ...accepted, status: null, signal: 'SIGSTOP' }, 'helper-signaled'],
    [{ status: null, error: { code: 'ETIMEDOUT' }, signal: 'SIGKILL' }, 'deadline-killed'],
    [{ status: null, error: { code: 'ETIMEDOUT' }, signal: 'SIGSTOP' }, 'deadline-other'],
    [{ status: null, error: { code: 'EACCES' } }, 'spawn-failed'],
  ]) {
    assert.equal(describe('write-v1', fixture).category, expected);
  }
});

test('unexpected values cannot appear in fixture output', () => {
  assert.deepEqual(describe('/fake/not-a-real-user/private-op', {
    status: 86, stdout: Buffer.from('fixture output'), signal: 'fixture unexpected signal',
    error: { code: 'fixture arbitrary code', message: 'fixture error detail' },
  }), {category: 'spawn-failed', operation: 'unknown', status: 'other', code: 'other', signal: 'other'});
});
