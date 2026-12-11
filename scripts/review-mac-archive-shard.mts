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
const stager = fileURLToPath(new URL('./stage-mac-arm-historical-archive.py', import.meta.url));
const shard = process.argv[2] ?? '';
const batches: Record<string, [number, number]> = {
  'intel-50-60': [50, 60], 'intel-61-71': [61, 71], 'intel-72-82': [72, 82],
  'intel-83-91': [83, 91], 'native-144-151': [144,151], 'native-152-159': [152,159],
  'diagnose-58-63': [58,63], 'diagnose-64-69': [64,69], 'diagnose-70-75': [70,75],
  'ordinary-93-98': [93,98], 'ordinary-99-104': [99,104], 'ordinary-105-110': [105,110],
  'ordinary-111-116': [111,116], 'ordinary-117-122': [117,122], 'ordinary-123-128': [123,128],
  'ordinary-129-134': [129,134], 'ordinary-135-140': [135,140], 'ordinary-141-143': [141,143],
  'diagnose-115-116': [115,116], 'diagnose-117-122': [117,122], 'diagnose-123-125': [123,125],
};
if (!Object.hasOwn(batches, shard)) throw new Error('Invalid archive review shard.');
const [from, to] = batches[shard];
const ledger = await read('../docs/research/apple-silicon-milestone-ledger.json');
const modern = await read('../docs/research/apple-silicon-modern-archive-observations.json');
const rows = [];

async function readOrdinaryNativePin(revision: string) {
  if (!/^[1-9][0-9]{4,8}$/.test(revision)) throw new Error('Invalid exact native revision');
  const name = `Mac_Arm/${revision}/chrome-mac.zip`;
  const url = new URL('https://storage.googleapis.com/storage/v1/b/chromium-browser-snapshots/o/' +
    encodeURIComponent(name));
  url.searchParams.set('fields', 'name,generation,size,crc32c');
  const signal = AbortSignal.timeout(12_000);
  const response = await fetch(url, {
    signal, redirect: 'error',
    headers: { accept: 'application/json', 'accept-encoding': 'identity' },
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error('Exact native object metadata unavailable');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const part of response.body) {
    bytes += part.length;
    if (bytes > 8192) throw new Error('Unexpected exact object response size');
    chunks.push(Buffer.from(part));
  }
  signal.throwIfAborted();
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (data?.name !== name || typeof data.size !== 'string' ||
      !/^[1-9][0-9]{0,9}$/.test(data.size)) {
    throw new Error('Exact native object metadata did not match');
  }
  return { ...data, size: Number(data.size) };
}

for (let milestone = from; milestone <= to; milestone++) {
  const prefix = milestone < 92 ? 'Mac' : 'Mac_Arm';
  const ordinary = milestone >= 93 && milestone <= 143;
  const source = (prefix === 'Mac' || ordinary ? ledger.rows : modern.rows)
    .find((x: {milestone: number}) => x.milestone === milestone);
  if (!source) throw new Error(`Missing source for M${milestone}`);
  const home = await mkdtemp(join(tmpdir(),'chvm-archive-review-'));
  let stage = 'exact metadata';
  let object: string | undefined;
  try {
    const p = ordinary ? await readOrdinaryNativePin(String(source.revision))
      : prefix === 'Mac' ? source : source.object;
    if (!p) throw new Error('Missing reviewed metadata');
    const revision = prefix === 'Mac' || ordinary ? String(source.revision) : p.name.split('/')[1];
    const pin = pinMacSnapshotArchive({ prefix, revision, generation:p.generation, size:p.size, crc32c:p.crc32c });
    object = pin.name;
    if (prefix === 'Mac_Arm' && pin.name !== p.name) throw new Error('Mismatched reviewed Mac object name');
    stage = 'download';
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
      const unexpectedModes = Object.entries(inventory.unexpectedModes ?? {}).flatMap(([mode, detail]) => {
        if (!/^[0-7]{3}$/.test(mode) || !detail || typeof detail !== 'object' ||
            !('count' in detail) || !Number.isSafeInteger(detail.count) ||
            !('examples' in detail) || !Array.isArray(detail.examples)) return [];
        return [{ mode, count: detail.count, examples: detail.examples.filter((x: unknown) =>
          typeof x === 'string' && /^chrome-mac\/Chromium\.app\/[ -~]{1,250}$/.test(x)).slice(0,4) }];
      }).slice(0,16);
      rows.push({milestone, object:pin.name, status:'unverified', stage,
        reason:inventory.inventoryFailure, frameworkCandidates, unexpectedModes});
      continue;
    }
    // A release tag can point to a .0 Chromium snapshot, not the branded release patch.
    // The inspector requires exact same milestone and records the actual embedded version.
    const alreadyObserved = ordinary ? undefined : prefix === 'Mac' ? source.plistVersion : source.version;
    if (alreadyObserved !== undefined && inventory.version !== alreadyObserved) {
      throw new Error('Bundle identity differs from the reviewed observation');
    }
    const row = { milestone, pin: {
      name: pin.name, generation: pin.generation, size: pin.size, crc32c: pin.crc32c,
    }, inventory };
    if (inventory.readOnlyShaderCache === true) {
      stage = 'staging';
      const receipt = await new Promise<string>((resolve, reject) => {
        const child = execFile('/usr/bin/python3', ['-I', stager, '--reviewed-pin-from-stdin', archive], {
          env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: home },
          timeout: 90_000, maxBuffer: 8192,
        }, (error, output) => error ? reject(error) : resolve(output));
        child.stdin?.on('error', () => {}); // Child exit supplies the outcome.
        child.stdin?.end(JSON.stringify(row));
      });
      const staged = JSON.parse(receipt);
      if (staged.bundleStaged !== true || staged.browserExecuted !== false ||
          staged.archive + '/chrome-mac.zip' !== pin.name || staged.files !== inventory.files) {
        throw new Error('Unexpected archive staging receipt');
      }
    }
    rows.push(row);
  } catch {
    // Public CI output includes no local paths or raw transport errors.
    rows.push({milestone, object, status:'unverified', stage});
  } finally {
    await rm(home,{recursive:true,force:true});
  }
}
console.log(JSON.stringify({shard, rows},null,2));
if (rows.some(x => !('inventory' in x))) process.exitCode = 1;
