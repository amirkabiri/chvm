import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { downloadSnapshotArchive } from '../src/lib/downloader.js';
import { pinMacSnapshotArchive } from '../src/lib/snapshot-archive-metadata.js';

const exec = promisify(execFile);
const read = async (path: string) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const review = fileURLToPath(new URL('./inspect-pinned-mac-bundle.py', import.meta.url));
const shard = process.argv[2] ?? '';
const batches: Record<string, [number, number]> = {
  'intel-50-60': [50, 60], 'intel-61-71': [61, 71], 'intel-72-82': [72, 82],
  'intel-83-91': [83, 91], 'native-144-151': [144,151], 'native-152-159': [152,159],
  'diagnose-58-63': [58,63], 'diagnose-64-69': [64,69], 'diagnose-70-75': [70,75],
};
if (!Object.hasOwn(batches, shard)) throw new Error('Invalid archive review shard.');
const [from, to] = batches[shard];
const ledger = await read('../docs/research/apple-silicon-milestone-ledger.json');
const modern = await read('../docs/research/apple-silicon-modern-archive-observations.json');
const rows = [];
for (let milestone = from; milestone <= to; milestone++) {
  const prefix = milestone < 92 ? 'Mac' : 'Mac_Arm';
  const source = (prefix === 'Mac' ? ledger.rows : modern.rows)
    .find((x: {milestone: number}) => x.milestone === milestone);
  const p = prefix === 'Mac' ? source : source?.object;
  if (!p) throw new Error(`Missing archive pin for M${milestone}`);
  const revision = prefix === 'Mac' ? String(p.revision) : p.name.split('/')[1];
  const pin = pinMacSnapshotArchive({ prefix, revision, generation:p.generation, size:p.size, crc32c:p.crc32c });
  if (prefix === 'Mac_Arm' && pin.name !== p.name) throw new Error('Mismatched reviewed Mac object name');
  const home = await mkdtemp(join(tmpdir(),'chvm-archive-review-'));
  let stage: string = "download";
  try {
    const archive = join(home,'archive.zip');
    await downloadSnapshotArchive(pin, archive);
    stage = "inventory";
    const {stdout} = await exec('/usr/bin/python3', ['-I', review, archive,String(milestone),
      prefix === 'Mac' ? 'x86_64' : 'arm64'], {timeout:90_000, maxBuffer:128 * 1024});
    const inventory = JSON.parse(stdout);
    if (typeof inventory.inventoryFailure === 'string' && /^[A-Za-z0-9 _-]{1,80}$/.test(inventory.inventoryFailure)) {
      const frameworkCandidates = Array.isArray(inventory.frameworkCandidates)
        ? inventory.frameworkCandidates.filter((x: unknown) => typeof x === 'string' &&
          /^chrome-mac\/Chromium\.app\/Contents\/[ -~]{1,240}\/Chromium Framework$/.test(x)).slice(0,4)
        : [];
      rows.push({milestone, object:pin.name, status:'unverified', stage, reason:inventory.inventoryFailure, frameworkCandidates});
      continue;
    }
    const alreadyObserved = prefix === 'Mac' ? source.plistVersion : source.version;
    if (alreadyObserved !== undefined && inventory.version !== alreadyObserved) {
      throw new Error('Bundle identity differs from the reviewed observation');
    }
    rows.push({milestone, pin:{ name:pin.name, generation:pin.generation, size:pin.size, crc32c:pin.crc32c }, inventory});
  } catch {
    // Public CI output includes no local paths or raw transport errors.
    rows.push({milestone, object:pin.name, status:'unverified', stage});
  } finally {
    await rm(home,{recursive:true,force:true});
  }
}
console.log(JSON.stringify({shard, rows},null,2));
if (rows.some(x => !('inventory' in x))) process.exitCode = 1;
