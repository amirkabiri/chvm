import { reportCliError } from '../lib/sentry-telemetry.js';
import type { Command } from 'commander';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { assertHistoricalNativeHost } from '../lib/historical-host.js';
import { installHistoricalSnapshot, locateHistoricalSnapshot } from '../lib/historical-snapshot.js';
import { getChvmHome } from '../lib/storage.js';

const historicalRevision = '664998';

interface ResearchOptions {
  directory: string;
  localTestOnly?: boolean;
}

async function researchAction(revision: string, options: ResearchOptions, install: boolean): Promise<void> {
  try {
    if (revision !== historicalRevision) {
      throw new Error('This research pilot accepts only exact Chromium revision 664998.');
    }
    if (install && !options.localTestOnly) {
      throw new Error('Use --local-test-only to acknowledge isolated local testing, not browsing.');
    }
    await assertHistoricalNativeHost();
    if (!/^[A-Za-z]:[\\/]/.test(options.directory)) {
      throw new Error('Use an absolute, drive-qualified --directory for the disposable research state.');
    }
    const ordinaryHomes = [resolve(getChvmHome()), resolve(homedir(), '.chvm')];
    const directory = resolve(options.directory);
    const executable = install
      ? await installHistoricalSnapshot(directory, ordinaryHomes)
      : await locateHistoricalSnapshot(directory, ordinaryHomes);
    console.log(executable);
  } catch (error) {
    console.error('Error: ' + (error instanceof Error ? error.message : 'Historical snapshot research failed.'));
    const report = reportCliError(error, 'research');
    if (report) await report;
    process.exitCode = 1;
  }
}

export function registerResearchCommand(program: Command): void {
  const research = program.command('research')
    .description('Isolated local testing with one opt-in historical Chromium snapshot');
  research.command('install <revision>')
    .description('Install revision 664998 on native Windows x64 without launching it')
    .requiredOption('--directory <path>', 'Absolute path to an existing empty scratch directory')
    .option('--local-test-only', 'Acknowledge isolated local fixtures only, not browsing')
    .allowExcessArguments(false)
    .action((revision: string, options: ResearchOptions) => researchAction(revision, options, true));

  research.command('which <revision>')
    .description('Locate the executable in an existing research directory')
    .requiredOption('--directory <path>', 'The same absolute research directory')
    .allowExcessArguments(false)
    .action((revision: string, options: ResearchOptions) => researchAction(revision, options, false));
}
