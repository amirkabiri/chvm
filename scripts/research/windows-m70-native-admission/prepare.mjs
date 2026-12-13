// Generate input for the single native probe from an exact reviewed source.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [reviewed, destination] = process.argv.slice(2);
assert.ok(reviewed && destination && process.argv.length === 4);
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.GITHUB_REPOSITORY, 'amirkabiri/chvm');
assert.equal(execFileSync('git.exe', ['rev-parse','HEAD'], {cwd:reviewed,encoding:'utf8'}).trim(),
  '5e829371a43e3c908bdaa340c377444542d6a529');
const file = 'src/lib/windows-m70-runtime-tree.ts';
const pinned = execFileSync('git.exe', ['show','HEAD:' + file], {cwd:reviewed,encoding:'utf8'});
assert.equal(readFileSync(join(reviewed,file),'utf8').replace(/\r\n/g,'\n'), pinned);
const dirs = JSON.parse(/^const directories = new Set\((\[.+\])\);$/m.exec(pinned)[1]);
const rows = /^const files = new Map<string, readonly \[number, string\]>\(\[\n([\s\S]*?)\n\]\);$/m.exec(pinned)[1]
  .split('\n').map(s => {
    const [name, metadata] = JSON.parse(s.trim().replace(/,$/,''));
    assert.ok(Array.isArray(metadata) && metadata.length === 2);
    return [name, ...metadata];
  });
assert.deepEqual(dirs, ['MEIPreload','locales','swiftshader']);
assert.equal(rows.length,74);
assert.equal(new Set(rows.map(row => row[0].toLowerCase())).size,74);
assert.equal(rows.reduce((sum,row) => sum+row[1],0),314696605);
assert.deepEqual(rows.find(row=>row[0] === 'chrome.exe'), ['chrome.exe',1741824,
  '1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674']);
for (const [path, size, sha] of rows) {
  assert.match(path,/^[A-Za-z0-9_. -]+(?:\/[A-Za-z0-9_. -]+)?$/);
  for (const leaf of path.split('/')) assert.ok(leaf && !leaf.endsWith('.') && !leaf.endsWith(' '));
  assert.ok(Number.isSafeInteger(size) && size > 0 && size < 128 * 1024 * 1024);
  assert.match(sha,/^[0-9a-f]{64}$/);
}
const header = [
  '// Exact immutable #405 input, verified by this CI workflow.',
  'static constexpr const wchar_t* kDirectories[] = {' + dirs.map(name => 'L' + JSON.stringify(name)).join(', ') + '};',
  'static constexpr RuntimeFile kFiles[] = {',
  ...rows.map(([name, size, sha]) => '  {L' + JSON.stringify(name) + ', ' + size + 'ULL, ' + JSON.stringify(sha) + '},'),
  '};',
].join('\n') + '\n';
writeFileSync(destination, header, {flag:'wx'});
console.log('Prepared all 74 file pins and 3 directory pins from the exact reviewed #405 source.');
