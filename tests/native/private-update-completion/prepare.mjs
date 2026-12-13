import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { macDiagnosticsMember, verifyMacDiagnosticsHandoff } from '../../../scripts/release/mac-diagnostics-artifact.mjs';

const [mode, directory, source, hash] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync('package.json'));
assert.equal(manifest.name, 'chvm');
if (mode === 'manifest') {
  assert.equal(manifest.private, undefined);
  assert.deepEqual(manifest.files, ['dist/cli.cjs', 'README.md', 'package.json', 'CHANGELOG.md']);
  manifest.private = true;
  manifest.files.push(macDiagnosticsMember);
  writeFileSync('package.json', JSON.stringify(manifest, null, 2) + '\n');
} else {
  assert.equal(mode, 'native');
  assert.equal(manifest.private, true);
  const bytes = readFileSync(join(directory, 'probe'));
  verifyMacDiagnosticsHandoff(JSON.parse(readFileSync(join(directory, 'handoff.json'))), source, hash, bytes);
  writeFileSync(macDiagnosticsMember, bytes, { flag: 'wx', mode: 0o755 });
}
