import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';

// The release job must reproduce the exact pre-packed bytes on another runner.
// Sentry CLI preserves a pre-existing debug ID and inserts the standard
// matching runtime snippet. Seed it from the genuine un-injected bundle.
const cli = 'dist/cli.cjs';
const javascript = readFileSync(cli);
assert.ok(javascript.length > 0);
assert.doesNotMatch(javascript.toString('utf8').slice(-2048), /\/\/# debugId=/);
const bytes = createHash('sha256').update(javascript).digest().subarray(0, 16);
bytes[6] = (bytes[6] & 15) | 64;
bytes[8] = (bytes[8] & 63) | 128;
const hex = bytes.toString('hex');
const id = hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
appendFileSync(cli, '\n//# debugId=' + id + '\n');
