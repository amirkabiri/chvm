import { reportCliError } from '../lib/sentry-telemetry.js';
import { Command } from 'commander';
import { ChromiumRegistryTooLarge } from '../lib/installed-registry-encoding.js';
import { findInstalledExecutable, snapshotProvider } from '../lib/installed-executable.js';
import { linuxChromiumPreviewProvider, findLinuxChromiumPreview } from '../lib/linux-chromium-preview.js';
import { chromeForTestingProvider, findChromeForTesting } from '../lib/chrome-for-testing.js';
import { firefoxMozillaProvider, findFirefoxMozilla } from '../lib/firefox-mozilla.js';
import { getChvmHome, readInstalledRegistry } from '../lib/storage.js';
import { isMacOSArm } from '../lib/platform-check.js';
import { explicitAppleSiliconM80AlternateForHome, isAppleSiliconAlternateIdentity, assertExactAppleSiliconAlternateSelection, withoutAppleSiliconAlternateReceipts } from '../lib/apple-silicon-host-catalog.js';
import { appleSiliconM80Alternate } from '../lib/apple-silicon-trial-pin.js';

interface WhichOptions {
  json?: boolean;
  provider: string;
}

export function registerWhichCommand(program: Command): void {
  program
    .command('which <version>')
    .description('Print the executable path of an exact installed browser')
    .option('--json', 'Print a schemaVersion 1 JSON object')
    .option('--provider <name>', 'Browser provider (chromium-snapshot, chrome-for-testing, firefox-mozilla, or chromium-linux-preview)', snapshotProvider)
    .action(async (version: string, options: WhichOptions) => {
      try {
        const home = getChvmHome();
        if (options.provider === chromeForTestingProvider) {
          const result = await findChromeForTesting(version, home);
          console.log(options.json ? JSON.stringify(result) : result.executablePath);
          return;
        }
        if (options.provider === linuxChromiumPreviewProvider) {
          const result = await findLinuxChromiumPreview(version, home);
          console.log(options.json ? JSON.stringify(result) : result.executablePath);
          return;
        }
        if (options.provider === firefoxMozillaProvider) {
          const result = await findFirefoxMozilla(version, home);
          console.log(options.json ? JSON.stringify(result) : result.executablePath);
          return;
        }
        if (options.provider !== snapshotProvider) {
          throw new Error('Unsupported provider. Use chromium-snapshot, chrome-for-testing, firefox-mozilla, or chromium-linux-preview.');
        }
        const { AmbiguousChromiumRegistryError, decodeChromiumLocatorRegistry } =
          await import('../lib/chromium-locator-registry.js');
        const installed = await readInstalledRegistry(home, decodeChromiumLocatorRegistry).catch((error: unknown) => {
          if (error instanceof AmbiguousChromiumRegistryError || error instanceof ChromiumRegistryTooLarge) throw error;
          throw new Error('Could not read the installed Chromium registry.');
        });
        const nativeMac = isMacOSArm();
        if (nativeMac && isAppleSiliconAlternateIdentity(version, version)) {
          assertExactAppleSiliconAlternateSelection(version, appleSiliconM80Alternate.version,
            appleSiliconM80Alternate.revision, await explicitAppleSiliconM80AlternateForHome(true, home, version));
        }
        const result = await findInstalledExecutable(version, withoutAppleSiliconAlternateReceipts(installed, nativeMac, version), home);
        if (nativeMac && isAppleSiliconAlternateIdentity(result.versionLabel, result.revision)) {
          assertExactAppleSiliconAlternateSelection(version, result.versionLabel, result.revision,
            await explicitAppleSiliconM80AlternateForHome(true, home, version));
        }
        console.log(options.json ? JSON.stringify(result) : result.executablePath);
      } catch (error) {
        console.error('Error: ' + (error as Error).message);
        const report = reportCliError(error, 'which');
        if (report) await report;
        process.exitCode = 1;
      }
    });
}
