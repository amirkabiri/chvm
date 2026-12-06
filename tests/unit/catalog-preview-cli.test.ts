import { afterEach, beforeEach, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(
  new URL('../../src/manifest/preview-cli.ts', import.meta.url)
);
const release = {
  version: '99.0.9.0',
  channel: 'Stable',
  platform: 'Mac',
  chromium_main_branch_position: 400010,
};
const matches = [{ target: 'Mac_Arm', revision: '400010' }];
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'catalog preview fixture '));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function run(...args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(NODE_OPTIONS|NODE_USE_ENV_PROXY)$/i.test(key)
    )
  );
  return spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });
}

test('reads two explicit files with spaces and prints only a preview', async () => {
  const releaseFile = join(root, 'release rows.json');
  const matchesFile = join(root, 'archive matches.json');
  const releaseText = JSON.stringify([release]);
  const matchesText = JSON.stringify(matches);
  await writeFile(releaseFile, releaseText);
  await writeFile(matchesFile, matchesText);

  const result = run(
    '--target',
    'Mac_Arm',
    '--releases',
    releaseFile,
    '--matches',
    matchesFile
  );

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual({
    mode: 'preview-only',
    target: 'Mac_Arm',
    rows: [release],
  });
  expect((await readdir(root)).sort()).toEqual([
    'archive matches.json',
    'release rows.json',
  ]);
  expect(await readFile(releaseFile, 'utf8')).toBe(releaseText);
  expect(await readFile(matchesFile, 'utf8')).toBe(matchesText);
});

test('does not emit a preview or create output for an invalid listing', async () => {
  const releaseFile = join(root, 'release rows.json');
  const matchesFile = join(root, 'archive matches.json');
  await writeFile(releaseFile, JSON.stringify([release]));
  const invalidMatches = '{"items": []}';
  await writeFile(matchesFile, invalidMatches);

  const result = run(
    '--target',
    'Mac_Arm',
    '--releases',
    releaseFile,
    '--matches',
    matchesFile
  );

  expect(result.error).toBeUndefined();
  expect(result.status).not.toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr.trim()).not.toBe('');
  expect(result.stderr).not.toContain(root);
  expect((await readdir(root)).sort()).toEqual([
    'archive matches.json',
    'release rows.json',
  ]);
  expect(await readFile(matchesFile, 'utf8')).toBe(invalidMatches);
});
