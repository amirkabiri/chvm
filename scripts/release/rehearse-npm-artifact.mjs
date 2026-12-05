import assert from 'node:assert/strict';
import { appendFile, readFile, rm } from 'node:fs/promises';
import { prepareArtifact, rehearseCandidate } from './npm-artifact.mjs';

// This does not call semantic-release, use registry credentials or create tags.
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const artifact = await prepareArtifact(process.cwd(), version);
try {
  await rehearseCandidate(artifact, process.cwd());
  console.log(`npm dry-run accepted the same verified ${version} tarball.`);
  await appendFile(artifact.path, ' changed');
  await assert.rejects(rehearseCandidate(artifact, process.cwd()),
    /Verified tarball bytes changed before publishing/);
  console.log('Modified bytes blocked before invoking npm publish.');
} finally {
  await rm(artifact.directory, { recursive: true, force: true });
}
