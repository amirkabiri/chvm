'use strict';

// This is fixture metadata, never CLI output or feedback. Do not serialize
// Error.message, argv, stdin/stdout bytes, a path, or an arbitrary return code.
function classify(operation, result) {
  if (result.error?.code === 'ETIMEDOUT') {
    return result.signal === 'SIGKILL' ? 'deadline-killed' : 'deadline-other';
  }
  if (result.error) return 'spawn-failed';
  if (result.signal) return 'helper-signaled';
  if (result.status === 4) return 'storage-or-lock-refused';
  if (result.status === 2) return 'input-or-host-refused';
  if (result.status !== 0) return 'other-helper-exit';
  if (!Buffer.isBuffer(result.stdout) ||
      (operation === 'write-v1' && result.stdout.length !== 0)) return 'invalid-helper-output';
  return 'accepted';
}

function describe(operation, result) {
  return {
    category: classify(operation, result),
    operation: ['read-v1', 'write-v1'].includes(operation) ? operation : 'unknown',
    status: result.status == null ? null : [0, 2, 4].includes(result.status) ? result.status : 'other',
    code: result.error ? result.error.code === 'ETIMEDOUT' ? 'ETIMEDOUT' : 'other' : null,
    signal: result.signal ? result.signal === 'SIGKILL' ? 'SIGKILL' : 'other' : null,
  };
}
module.exports = { describe };
