import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { verifyLedger } from '../scripts/verify-apple-silicon-ledger.mjs';
const data = file => JSON.parse(readFileSync(new URL(file,import.meta.url),'utf8'));
const ledger = () => data('../docs/research/apple-silicon-milestone-ledger.json');
const manifest = () => data('../public/manifest/mac_arm.json');
test('validates exact committed manifest and all proposed gaps',()=>verifyLedger(ledger(),manifest()));
test('rejects missing and duplicated rows',()=>{
  const a=ledger();a.rows.splice(32,1);assert.throws(()=>verifyLedger(a,manifest()),/Incomplete/);
  const b=ledger();b.rows[32]=b.rows[31];assert.throws(()=>verifyLedger(b,manifest()),/Missing or duplicate/);
});
test('keeps ordinary native identities unchanged',()=>{
  const x=ledger();x.rows[113-50].revision++;
  assert.throws(()=>verifyLedger(x,manifest()),/Existing native selector changed for M113/);
});
test('requires native M92 and exact latest Stable CfT fallback',()=>{
  const a=ledger();a.rows[92-50].revision=885289;
  assert.throws(()=>verifyLedger(a,manifest()),/Invalid native M92/);
  const b=ledger();b.rows.at(-1).fallbackCfT.version='159.0.8154.61';
  assert.throws(()=>verifyLedger(b,manifest()),/Invalid modern candidate/);
});
