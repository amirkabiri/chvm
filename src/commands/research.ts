import { reportCliError } from '../lib/sentry-telemetry.js';
import type { Command } from 'commander';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { assertHistoricalNativeHost } from '../lib/historical-host.js';
import { installHistoricalSnapshot, locateHistoricalSnapshot } from '../lib/historical-snapshot.js';
import { listAppleSiliconTrialPins } from '../lib/apple-silicon-trial-pin.js';
import { fetchAppleSiliconTrialArchive } from '../lib/experimental-mac-fetch.js';
import { openStagedMacTrial } from '../lib/experimental-mac-launch.js';
import { stageExperimentalMacSnapshot } from '../lib/experimental-mac-staging.js';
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
  const research = program.command('research', { hidden: true })
    .description('Opt-in Chromium snapshots for isolated local compatibility testing');

  research.command('mac-builds')
    .description('List the reviewed Apple Silicon offline trial builds without network access')
    .allowExcessArguments(false)
    .action(() => {
      for (const { milestone, version, identifier, architecture } of listAppleSiliconTrialPins()) {
        console.log(`M${milestone}\t${version}\t${identifier}\t${architecture}`);
      }
    });

  research.command('fetch-mac <pin>')
    .description('Fetch and verify one exact Chromium ZIP; does not install or launch the browser')
    .requiredOption('--directory <path>', 'Absolute path to an existing private output directory (mode 0700)')
    .allowExcessArguments(false)
    .action(async (pin: string, options: { directory: string }) => {
      try {
        console.log(await fetchAppleSiliconTrialArchive(pin, options.directory));
      } catch (error) {
        console.error('Error: ' + (error instanceof Error ? error.message : 'Could not fetch the trial ZIP.'));
        process.exitCode = 1;
      }
    });

  for (const open of [false, true]) {
    research.command(open ? 'open-mac <pin>' : 'stage-mac <pin>')
      .description(open
        ? 'Stage and request a GUI launch of one pinned browser in a disconnected guest'
        : 'Stage an experimental Apple Silicon snapshot from a local ZIP without launching it')
      .requiredOption('--archive <path>', 'Absolute path to the exact pinned official Chromium ZIP (use a reviewed revision or M-prefixed milestone)')
      .requiredOption('--python <path>', 'Absolute path to an existing trusted Python 3.11+ executable')
      .option('--offline-guest', 'Confirm this is a disposable macOS guest with no network adapter')
      .allowExcessArguments(false)
      .action(async (revision: string, options: { archive: string; python: string; offlineGuest?: boolean }) => {
        try {
          const offlineGuest = options.offlineGuest === true;
          const stage = await stageExperimentalMacSnapshot(revision, options.archive, options.python, offlineGuest);
          if (!open) {
            console.log(stage.bundle);
            return;
          }
          await openStagedMacTrial(stage, offlineGuest);
          console.log('Launch requested in the guest. Browser startup has not been verified.');
        } catch (error) {
          console.error('Error: ' + (error instanceof Error ? error.message : 'Experimental Mac trial failed.'));
          process.exitCode = 1;
        }
      });
  }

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
