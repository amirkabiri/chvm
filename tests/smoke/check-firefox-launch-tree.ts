import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { verifyFirefoxLaunchTree } from '../../src/lib/firefox-launch-tree.js';

async function main() {
  const [root] = process.argv.slice(2);
  if (process.argv.length !== 3 || root === undefined) throw new Error('Provide one Firefox root.');
  // This is a committed CI fixture, not metadata supplied by the install.
  const raw = await readFile('tests/fixtures/firefox-launch/153.9.0esr-linux64.json', 'utf8');
  const inventory = JSON.parse(raw) as {
    archiveSha256: string;
    files: Record<string, { size: number; sha256: string }>;
  };
  const files = Object.values(inventory.files);
  if (inventory.archiveSha256 !== '59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99' ||
      files.length !== 53 || files.reduce((n, entry) => n + entry.size, 0) !== 323_228_943) {
    throw new Error('Unexpected committed Firefox launch inventory.');
  }
  const timingsMs: number[] = [];
  for (let pass = 0; pass < 2; pass++) {
    const start = performance.now();
    await verifyFirefoxLaunchTree(root, inventory.files);
    timingsMs.push(Math.round(performance.now() - start));
  }
  console.log(JSON.stringify({ files: files.length, firstPassMs: timingsMs[0], immediateRereadMs: timingsMs[1], browserStarted: false }));
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Firefox launch tree check failed.');
  process.exitCode = 1;
});
