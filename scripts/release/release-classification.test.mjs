import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const policy = JSON.parse(await readFile(new URL('../../.releaserc.json', import.meta.url), 'utf8'));
const [, options] = policy.plugins.find(([name]) => name === '@semantic-release/commit-analyzer');
const [, releaseNotes] = policy.plugins.find(([name]) => name === '@semantic-release/release-notes-generator');
const fromSemanticRelease = createRequire(import.meta.resolve('semantic-release'));
const { analyzeCommits } = await import(
  pathToFileURL(fromSemanticRelease.resolve('@semantic-release/commit-analyzer')).href
);

const docs = 'docs: explain feedback and optional diagnostic history (#260)';
const cases = [
  ['docs only', [docs], null],
  ['multiple documentation and maintenance commits', [docs, 'docs(cli): add examples', 'chore: clean CI'], null],
  ['docs with a fix', [docs, 'fix: preserve install receipts'], 'patch'],
  ['docs with a feature', [docs, 'feat: add a new command'], 'minor'],
  ['breaking-change notes still win', ['docs(cli): rename a command\n\nBREAKING CHANGE: the old command is gone.'], 'major'],
  ['the policy change does not ship a new package', ['chore(release): skip docs-only npm releases'], null],
];

for (const [label, messages, expected] of cases) {
  test(label, async () => {
    const commits = messages.map((message, index) => ({ message, hash: String(index).padStart(40, '0') }));
    const actual = await analyzeCommits(options, { cwd: process.cwd(), commits, logger: { log() {} } });
    assert.equal(actual, expected);
  });
}

test('docs remain visible in release notes', () => {
  const section = releaseNotes.presetConfig.types.find(({ type }) => type === 'docs');
  assert.ok(section?.section);
  assert.notEqual(section.hidden, true);
});

test('release notes distinguish issue references from closing actions', async () => {
  const { generateNotes } = await import(
    pathToFileURL(fromSemanticRelease.resolve('@semantic-release/release-notes-generator')).href
  );
  const notes = await generateNotes(releaseNotes, {
    cwd: process.cwd(),
    commits: [
      {
        message: 'docs: define Windows install-only helper release gates (#454)\n\nRefs #375 and #399.',
        hash: 'ade57ba2bcfc4a2639c9beba40d9e195578e6fd4',
      },
      {
        message: 'fix: mixed issue actions\n\nFixes #999001\nRefs #999002',
        hash: 'a'.repeat(40),
      },
      { message: 'fix: mention #999003 in the subject', hash: 'b'.repeat(40) },
    ],
    lastRelease: { gitTag: 'v1.19.2' },
    nextRelease: { gitTag: 'v1.20.0', version: '1.20.0' },
    options: { repositoryUrl: 'https://github.com/amirkabiri/chvm.git' },
    logger: { log() {} },
  });
  assert.match(notes, /references \[#375\]\(https:\/\/github\.com\/amirkabiri\/chvm\/issues\/375\)/);
  assert.match(notes, /closes \[#999001\].*, references \[#999002\]/);
  assert.match(notes, /mention \[#999003\]/);
  assert.doesNotMatch(notes, /closes \[#(?:375|999002|999003)\]/);
});
