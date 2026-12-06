// Locator-only benchmark control, not a second CLI or a distribution candidate.
import { isAbsolute } from 'node:path';
import { findInstalledExecutable } from '../../../../src/lib/installed-executable.js';
import { isMacOSArm, isWindows } from '../../../../src/lib/platform-check.js';
import { readInstalledVersions } from '../../../../src/lib/storage.js';

async function main(): Promise<void> {
  if (!isMacOSArm() && !isWindows()) {
    throw new Error('Managed Chromium snapshots support only macOS Apple Silicon and Windows x64.');
  }
  const [command, selector, flag] = process.argv.slice(2);
  if (process.argv.length !== 5 || command !== 'which' || selector === undefined || flag !== '--json') {
    throw new Error('Prototype only supports which <selector> --json.');
  }
  const home = process.env.CHVM_HOME;
  if (!home || !isAbsolute(home)) {
    throw new Error('Prototype requires absolute CHVM_HOME.');
  }
  const installed: unknown = await readInstalledVersions(home).catch(() => {
    throw new Error('Could not read the installed Chromium registry.');
  });
  console.log(JSON.stringify(await findInstalledExecutable(selector, installed, home)));
}

void main().catch((error: unknown) => {
  console.error('Error: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
