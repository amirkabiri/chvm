import { Command } from 'commander';
import { findInstalledExecutable, snapshotProvider } from '../lib/installed-executable.js';
import { getChvmHome, readInstalledVersions } from '../lib/storage.js';

interface WhichOptions {
  json?: boolean;
  provider: string;
}

export function registerWhichCommand(program: Command): void {
  program
    .command('which <version>')
    .description('Print the executable path of an exact installed Chromium snapshot')
    .option('--json', 'Print a schemaVersion 1 JSON object')
    .option('--provider <name>', 'Browser provider (only chromium-snapshot is supported)', snapshotProvider)
    .action(async (version: string, options: WhichOptions) => {
      try {
        if (options.provider !== snapshotProvider) {
          throw new Error('Unsupported provider. Use chromium-snapshot.');
        }
        const home = getChvmHome();
        const installed = await readInstalledVersions(home).catch(() => {
          throw new Error('Could not read the installed Chromium registry.');
        });
        const result = await findInstalledExecutable(version, installed, home);
        console.log(options.json ? JSON.stringify(result) : result.executablePath);
      } catch (error) {
        console.error('Error: ' + (error as Error).message);
        process.exitCode = 1;
      }
    });
}
