import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import semanticRelease from 'semantic-release';
import { pinNotesDate, readStagedRelease } from './staged-release.mjs';

const cwd = process.cwd();
const env = process.env;
assert.equal(env.GITHUB_EVENT_NAME, 'push', 'The real publisher is restricted to main pushes');
assert.equal(env.GITHUB_REF, 'refs/heads/main');
assert.equal(env.CHVM_STAGED_SOURCE, env.GITHUB_SHA);
readStagedRelease({ cwd, env });
const config = JSON.parse(readFileSync(join(cwd, '.releaserc.json'), 'utf8'));
const matches = config.plugins.filter(entry => Array.isArray(entry) &&
  entry[0] === '@semantic-release/release-notes-generator');
assert.equal(matches.length, 1, 'Expected one release-notes generator');
const plugins = config.plugins.map(entry => entry === matches[0] ? pinNotesDate(entry, cwd, env) : entry);
const result = await semanticRelease({ plugins }, { cwd, env });
assert.ok(result, 'The live semantic run did not accept the staged release');
