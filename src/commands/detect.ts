import { reportCliError } from '../lib/sentry-telemetry.js';
import { Option, type Command } from 'commander';
import { discoverSystemBrowsers } from '../lib/system-browser-discovery.js';

interface DetectOptions {
  json?: boolean;
  jsonVersion?: '1' | '2';
}

/** Opt-in, metadata-only inventory. Never launches browsers or writes CHVM_HOME. */
export async function detectCommand(options: DetectOptions): Promise<void> {
  if (options.jsonVersion !== undefined && !options.json) {
    console.error('Error: --json-version requires --json.');
    process.exitCode = 1;
    return;
  }
  const schemaVersion = options.jsonVersion === '2' ? 2 : 1;
  try {
    const result = await discoverSystemBrowsers(undefined, undefined, {
      includeFirefox: !options.json || schemaVersion === 2,
    });
    // Absolute installation paths are not needed to identify a browser.
    const observations = result.observations.map(observation => {
      if (observation.state !== 'found') return observation;
      const { path: _path, ...metadata } = observation;
      return metadata;
    });
    const hostSupported = observations.length !== 0;
    if (options.json) {
      console.log(JSON.stringify({
        schemaVersion,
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
    .description('Check installed Safari, Firefox, or Edge without launching')
    .option('--json', 'Show a versioned JSON report (defaults to version 1)')
    .addOption(new Option('--json-version <version>', 'Use JSON version 1 or 2 (requires --json)')
      .choices(['1', '2']))
    .addHelpText(
      'after',
      '\nWindows x64: system Edge on standard C:\\Windows installations.\n' +
        'macOS ARM64: system Safari and Firefox in /Applications; Technology Preview is experimental.\n' +
        'To include Firefox in JSON, use --json --json-version 2.\n' +
        'Google Chrome is not detected. Use chvm ls to see Chromium builds managed by chvm.\n' +
        'Other hosts report unsupported. Detected files have not been launched.\n',
    )
    .action(detectCommand);
}
