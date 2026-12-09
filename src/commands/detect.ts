import { reportCliError } from '../lib/sentry-telemetry.js';
import type { Command } from 'commander';
import { discoverSystemBrowsers } from '../lib/system-browser-discovery.js';

interface DetectOptions {
  json?: boolean;
}

/** Opt-in, metadata-only inventory. Never launches browsers or writes CHVM_HOME. */
export async function detectCommand(options: DetectOptions): Promise<void> {
  try {
    const result = await discoverSystemBrowsers();
    // Absolute installation paths are not needed to identify a browser.
    const observations = result.observations.map(observation => {
      if (observation.state !== 'found') return observation;
      const { path: _path, ...metadata } = observation;
      return metadata;
    });
    const hostSupported = observations.length !== 0;
    if (options.json) {
      console.log(JSON.stringify({
        schemaVersion: 1,
        kind: 'system-browser-discovery',
        hostSupported,
        target: result.target,
        observations,
      }, null, 2));
      return;
    }

    if (!hostSupported) {
      console.log('System browser detection is not supported on this OS and architecture.');
      return;
    }
    for (const observation of observations) {
      const { provider, state } = observation;
      if (state === 'found') {
        console.log(`${provider}  ${observation.version}  (${observation.artifactArchitectures.join(', ')})`);
      } else {
        console.log(`${provider}  ${state === 'not-found' ? 'not found' : 'could not verify'}`);
      }
    }
  } catch (error) {
    console.error('Error: System browser detection failed.');
    const report = reportCliError(error, 'detect');
    if (report) await report;
    process.exitCode = 1;
  }
}

export function registerDetectCommand(program: Command): void {
  program
    .command('detect')
    .allowExcessArguments(false)
    .description('Inspect supported preinstalled browsers without starting them')
    .option('--json', 'Show a versioned JSON report')
    .addHelpText(
      'after',
      '\nWindows x64: system Edge on standard C:\\Windows installations.\n' +
        'macOS ARM64: system Safari; Technology Preview check is experimental.\n' +
        'Other hosts report unsupported. Detected files have not been launched.\n',
    )
    .action(detectCommand);
}
