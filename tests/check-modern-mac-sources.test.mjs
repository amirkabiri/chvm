import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { modernSources } from '../scripts/check-modern-mac-sources.mjs';
const load = x => JSON.parse(readFileSync(new URL(x,import.meta.url),'utf8'));
const ledger = load('../docs/research/apple-silicon-milestone-ledger.json');
const manifest = load('../public/manifest/mac_arm.json');
const body = name => ({name, generation:'1234567890123456', size:'88000000', crc32c:'NShngg=='});
test('compares bounded official listings and exact Mac ARM CfT metadata without fetching ZIPs',async()=>{
  let commits = 0, cft = 0;
  const x = await modernSources(ledger,manifest,async (url, opts)=>{
    assert.equal(url.origin,'https://storage.googleapis.com');
    assert.equal(opts.redirect,'error');
    if (url.pathname.endsWith('/chromium-browser-snapshots/o')) {
      commits++;
      const req = url.searchParams;
      assert.equal(req.get('matchGlob'),'Mac_Arm/*/chrome-mac.zip');
      const row = ledger.rows.find(r => r.milestone === 143 + commits);
      const radius = commits === 1 ? 96 : 16;
      const revision = row.branchPoint;
      assert.equal(req.get('startOffset'),`Mac_Arm/${revision-radius}/`);
      assert.equal(req.get('endOffset'),`Mac_Arm/${revision+radius+1}/`);
      return Response.json({items:[body(`Mac_Arm/${revision}/chrome-mac.zip`)]});
    }
    cft++;
    const name = decodeURIComponent(url.pathname.split('/').at(-1));
    assert.match(name,/^[0-9.]+\/mac-arm64\/chrome-mac-arm64.zip$/);
    return Response.json(body(name));
  });
  assert.equal(x.evidence,'object-metadata-only');
  assert.equal(commits,16);
  assert.equal(cft,16);
  assert.equal(x.report.at(-1).milestone,159);
  assert.equal(x.report.at(-1).snapshots.length,1);
});
test('treats only an exact 404 for the fallback as not present',async()=>{
  const x = await modernSources(ledger,manifest,async url=>url.pathname.endsWith('/o') ?
    Response.json({}) : new Response(null,{status:404}));
  assert.ok(x.report.every(x=>x.snapshots.length===0 && x.chromeForTesting===null));
  await assert.rejects(modernSources(ledger,manifest,async()=>new Response(null,{status:403})),/HTTP 403/);
});
test('refuses pagination or unrelated listing results',async()=>{
  await assert.rejects(modernSources(ledger,manifest,async()=>Response.json({nextPageToken:'another'})),/Incomplete/);
  await assert.rejects(modernSources(ledger,manifest,async()=>Response.json({items:[body('Mac/1234567/chrome-mac.zip')]})),/Unrelated/);
});
