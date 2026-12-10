// Read bounded object metadata only. This cannot assert bundle or runtime compatibility.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { verifyLedger } from './verify-apple-silicon-ledger.mjs';

const api = 'https://storage.googleapis.com/storage/v1/b/';
const headers = { accept: 'application/json', 'accept-encoding': 'identity' };
const fields = 'name,generation,size,crc32c';
const maxResponse = 64 * 1024;

async function request(url, fetcher) {
  const r = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.timeout(12_000) });
  if (r.status === 404) {
    await r.body?.cancel();
    return undefined;
  }
  if (r.status !== 200 || !r.body) {
    await r.body?.cancel();
    throw new Error(`Unexpected object metadata HTTP ${r.status}`);
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of r.body) {
    size += chunk.length;
    if (size > maxResponse) throw new Error('Object metadata exceeds the response budget');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function readObject(x, expectedName) {
  const binary = typeof x?.crc32c === 'string' ? Buffer.from(x.crc32c, 'base64') : null;
  if (x?.name !== expectedName || typeof x.generation !== 'string' ||
    !/^[1-9][0-9]{9,19}$/.test(x.generation) || typeof x.size !== 'string' ||
    !/^[1-9][0-9]{0,9}$/.test(x.size) || Number(x.size) < 65536 ||
    Number(x.size) > 1024 ** 3 || binary?.length !== 4 || binary.toString('base64') !== x.crc32c) {
    throw new Error('Unexpected pinned object metadata');
  }
  return { name: x.name, generation: x.generation, size: Number(x.size), crc32c: x.crc32c };
}

export async function modernSources(ledger, manifest, fetcher = fetch) {
  verifyLedger(ledger, manifest);
  const report = [];
  for (const { milestone, branchPoint, fallbackCfT } of ledger.rows.filter(r => r.track === 'modern-native-gap')) {
    const root = 'Mac_Arm/';
    const radius = milestone === 144 ? 96 : 16;
    const min = branchPoint - radius;
    const max = branchPoint + radius;
    if (String(min).length !== String(max).length) throw new Error('Revision digit boundary');
    const list = new URL(api + 'chromium-browser-snapshots/o');
    list.search = new URLSearchParams({
      prefix: root, startOffset: root + min + '/', endOffset: root + (max + 1) + '/',
      maxResults: '100', fields: `items(${fields}),nextPageToken`,
      matchGlob: root + '*/chrome-mac.zip',
    });
    const native = await request(list, fetcher);
    if (!native || (native.items !== undefined && !Array.isArray(native.items))) {
      throw new Error(`Unexpected snapshot listing for M${milestone}`);
    }
    if (native.nextPageToken) throw new Error(`Incomplete snapshot listing for M${milestone}`);
    const snapshots = [];
    for (const item of native.items ?? []) {
      const m = /^Mac_Arm\/([1-9][0-9]*)\/chrome-mac\.zip$/.exec(item?.name);
      if (!m || Number(m[1]) < min || Number(m[1]) > max) {
        throw new Error(`Unrelated path in M${milestone} listing`);
      }
      const object = readObject(item, m[0]);
      if (snapshots.some(x => x.name === object.name)) throw new Error('Duplicate native snapshot object');
      snapshots.push(object);
    }
    const cfName = `${fallbackCfT.version}/mac-arm64/chrome-mac-arm64.zip`;
    const cfURL = new URL(api + 'chrome-for-testing-public/o/' + encodeURIComponent(cfName));
    cfURL.searchParams.set('fields', fields);
    const cf = await request(cfURL, fetcher);
    report.push({
      milestone, branchPoint, snapshotWindow: [min, max], snapshots,
      chromeForTesting: cf === undefined ? null : readObject(cf, cfName),
    });
  }
  return { evidence: 'object-metadata-only', report };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [ledger, manifest] = process.argv.slice(2);
  if (!ledger || !manifest) throw new Error('Pass the ledger and Mac ARM manifest.');
  const read = async p => JSON.parse(await readFile(p, 'utf8'));
  console.log(JSON.stringify(await modernSources(await read(ledger), await read(manifest)), null, 2));
}
