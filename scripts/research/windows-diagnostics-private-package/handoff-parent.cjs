'use strict';
// The ordinary outputs and exit code below belong to a synthetic CLI process.
// It does not import the real shared collector or send data.
const assert = require('node:assert/strict');
const [entry, mode, exitString, rowHex] = process.argv.slice(2);
const bridge = require(entry);
const row=Buffer.from(rowHex,'hex');
assert.equal(row.length,5);
const requestedExit=Number(exitString);
assert.ok(requestedExit===0 || requestedExit===7);
process.stdout.write('ordinary fixture stdout\n');
process.stderr.write('ordinary fixture stderr\n');
process.exitCode=requestedExit;
process.once('beforeExit',()=>{
  // Exercise actual CLI lifecycle near exit. Never use the final exit event,
  // which does not permit asynchronous flush.
  const result=bridge.handoff(Buffer.concat([Buffer.from([67,72,1,2]),row,Buffer.from([0])]));
  if (mode==='native') assert.deepEqual(result,{queued:true});
  else if (mode==='absent') assert.deepEqual(result,{queued:false,reason:'no-helper'});
  else throw new Error('unknown fixture scenario');
});
