import { errorReportingEnabled, reportCliError } from '../lib/sentry-telemetry.js';
import { observeEarlyBrowserExit } from '../lib/browser-startup-observation.js';
/**
 * open command - Open a specific Chromium version
 */

import chalk from 'chalk';
import { execFile, spawn } from 'node:child_process';
import fs from 'fs/promises';
import { join, relative } from 'node:path';
import { Command } from 'commander';
import {
  getChvmHome,
  readAvailableVersions,
  readInstalledRegistry,
} from '../lib/storage.js';
import { prepareVersionToOpen } from '../lib/prepare-open.js';
import { installChromium } from './install.js';
import { linuxChromiumPreviewProvider, openLinuxChromiumPreview } from '../lib/linux-chromium-preview.js';
import { firefoxMozillaProvider } from '../lib/firefox-mozilla.js';
import { findSelectedSnapshotLaunch, snapshotProvider } from '../lib/installed-executable.js';
import { isMacOSArm, isWindows } from '../lib/platform-check.js';
import { appleSiliconPreviewForHome, withAppleSiliconPreview, appleSiliconHostPin, explicitAppleSiliconM80AlternateForHome, withExactAppleSiliconAlternate, isAppleSiliconAlternateIdentity, assertExactAppleSiliconAlternateSelection, withoutAppleSiliconAlternateReceipts } from '../lib/apple-silicon-host-catalog.js';
import { canRunIntelMacPreview } from '../lib/experimental-mac-launch.js';
import { appleSiliconM80Alternate } from '../lib/apple-silicon-trial-pin.js';

export interface OpenCommandOptions {
  disableCors?: boolean;
  provider?: string;
}

// LaunchServices selects an executable from the bundle metadata, not from
// the path we checked. Confirm that it names the managed Chromium entry.
async function verifyMacBundleEntry(directory: string): Promise<void> {
  const info = join(directory, 'Contents', 'Info.plist');
  try {
    if (!(await fs.lstat(info)).isFile() || await fs.realpath(info) !== info) {
      throw new Error('Invalid Info.plist path');
    }
    const entry = await new Promise<string>((complete, fail) => {
      execFile('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', info], {
        encoding: 'utf8',
        shell: false,
      }, (error, stdout) => error ? fail(error) : complete(stdout));
    });
    if (entry.replace(/\r?\n$/, '') === 'Chromium') return;
  } catch {
    // Keep the refusal independent of property contents and filesystem paths.
  }
  throw new Error('The installed Chromium app bundle does not name its managed Chromium executable.');
}

const HISTORICAL_MAC_DISPATCH_TIMEOUT_MS = 10_000;

async function dispatchHistoricalMacPreview(directory: string, args: string[]): Promise<void> {
  const result = await new Promise<'accepted' | 'timed-out' | 'unconfirmed'>(finish => {
    try {
      execFile('/usr/bin/open', ['-n', '-a', directory, '--args', ...args], {
        shell: false,
        timeout: HISTORICAL_MAC_DISPATCH_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: 4096,
      }, error => {
        if (!error) {
          finish('accepted');
          return;
        }
        // Terminating the launcher does not cancel a request already handed to
        // LaunchServices. Do not retry or forward paths, args, or child output.
        finish(error.killed && error.signal === 'SIGKILL' && error.code == null
          ? 'timed-out' : 'unconfirmed');
      });
    } catch {
      finish('unconfirmed');
    }
  });

  if (result === 'timed-out') {
    throw new Error('macOS did not confirm the launch request within 10 seconds. Chromium may still open.');
  }
  if (result === 'unconfirmed') {
    throw new Error('macOS did not confirm the launch request. Chromium startup is unknown.');
  }
  console.log('macOS accepted the launch request. Chromium startup is not verified.');
}

async function ensureDirectProfileDirectory(directory: string): Promise<void> {
  // mkdir without recursive traversal cannot create children through an
  // existing directory link. Validate each component before using it.
  await fs.mkdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  if (!(await fs.lstat(directory)).isDirectory() ||
      relative(directory, await fs.realpath(directory)) !== '') {
    throw new Error('The managed Chromium profile directory is redirected or invalid.');
  }
}

export async function openCommand(
  version: string,
  options: OpenCommandOptions
): Promise<void> {
  try {
    const chvmHome = getChvmHome();
    const nativeMac = isMacOSArm();
    const hostPreview = await appleSiliconPreviewForHome(nativeMac, chvmHome);
    const provider = options.provider ?? snapshotProvider;
    if (provider === linuxChromiumPreviewProvider) {
      await openLinuxChromiumPreview(version, chvmHome, options.disableCors);
      return;
    }
    if (provider === firefoxMozillaProvider) {
      const { openFirefoxMozilla } = await import('../lib/firefox-open.js');
      await openFirefoxMozilla(version, chvmHome, options.disableCors);
      return;
    }
    if (provider !== snapshotProvider) {
      throw new Error('Unsupported launch provider. Use chromium-snapshot, firefox-mozilla, or chromium-linux-preview.');
    }
    const { decodeChromiumLocatorRegistry } = await import('../lib/chromium-locator-registry.js');
    const readSnapshots = () => readInstalledRegistry(chvmHome, decodeChromiumLocatorRegistry);
    const installed = await readSnapshots();
    const alternateEnabled = await explicitAppleSiliconM80AlternateForHome(nativeMac, chvmHome, version);
    if (nativeMac && isAppleSiliconAlternateIdentity(version, version)) {
      assertExactAppleSiliconAlternateSelection(version, appleSiliconM80Alternate.version,
        appleSiliconM80Alternate.revision, alternateEnabled);
    }
    const versionToOpen = await prepareVersionToOpen(
      version,
      withoutAppleSiliconAlternateReceipts(installed, nativeMac, version),
      async () => withExactAppleSiliconAlternate(
        withAppleSiliconPreview(await readAvailableVersions(chvmHome), hostPreview), nativeMac, version, alternateEnabled,
      ),
      async (selector, installOptions) => {
        console.log(chalk.blue(`${selector} not installed. Installing...`));
        if (alternateEnabled && selector === appleSiliconM80Alternate.revision) {
          // The alternate is immutable but intentionally never installable by revision alone.
          return installChromium(version, { ...installOptions, exactRevision: false });
        }
        return installChromium(selector, installOptions ?? {});
      }
    );

    if (nativeMac && isAppleSiliconAlternateIdentity(versionToOpen.version, versionToOpen.revision)) {
      assertExactAppleSiliconAlternateSelection(version, versionToOpen.version, versionToOpen.revision,
        await explicitAppleSiliconM80AlternateForHome(nativeMac, chvmHome, version));
    }

    // A previously installed beta snapshot must keep preview protections even
    // when the overlay is disabled for listing and new installation.
    const priorPreview = Number(versionToOpen.version.split('.')[0]) < 93;
    const preview = isMacOSArm() && (hostPreview || priorPreview)
      ? appleSiliconHostPin(versionToOpen.version, versionToOpen.revision) : undefined;

    // Auto-install may have changed the registry. Re-read it and verify that
    // the selected label still identifies the same pinned revision.
    const { canonicalHome, directory, executablePath } = await findSelectedSnapshotLaunch(
      versionToOpen, await readSnapshots(), chvmHome
    );
    if (isMacOSArm()) await verifyMacBundleEntry(directory);
    if (preview && options.disableCors) throw new Error('Preview Chromium must retain normal browser security.');
    if (preview?.architecture === 'x86_64' && !(await canRunIntelMacPreview())) {
      throw new Error('This Chromium snapshot needs working Rosetta on Apple Silicon.');
    }

    if (options.disableCors) {
      console.log(
        chalk.yellow(
          '⚠️  WARNING: Running with --disable-web-security. This is insecure and should only be used for development.'
        )
      );
    }

    // Prepare profile directory
    const profiles = join(canonicalHome, 'profiles');
    await ensureDirectProfileDirectory(profiles);
    const profileDir = preview ? await fs.mkdtemp(join(profiles, 'preview-')) : join(profiles, versionToOpen.version);
    if (!preview) await ensureDirectProfileDirectory(profileDir);

    const args: string[] = [`--user-data-dir=${profileDir}`];
    if (preview) {
      console.warn('Historical Chromium preview: use trusted local test pages, not everyday browsing.');
      const { version: label, revision } = versionToOpen;
      if (label === '50.0.2661.0' && String(revision) === '378085') {
        console.warn('Known Apple Silicon issue: this Chromium build showed a blank window on a tested M1 (chvm issue #353).');
      } else if (label === '80.0.3987.0' && String(revision) === '722274') {
        console.warn('Known Apple Silicon issue: this Chromium build closed before showing its toolbar on a tested M1 (chvm issue #353).');
      }
      if (preview === appleSiliconM80Alternate) {
        console.warn('Alternate Chromium preview: archive verified; Apple Silicon launch is not verified.');
      }
      args.push('about:blank');
    }
    if (options.disableCors) {
      args.push('--disable-web-security');
    }

    console.log(chalk.green(`Opening Chromium ${versionToOpen.version}...`));

    // macOS
    if (isMacOSArm()) {
      if (preview && priorPreview) {
        await dispatchHistoricalMacPreview(directory, args);
        return;
      }
      // Use LaunchServices without asking a shell to reparse paths or flags.
      // A new app process can hand off to the browser already using this profile.
      await new Promise<void>((complete, fail) => {
        execFile('/usr/bin/open', ['-n', '-a', directory, '--args', ...args], {
          shell: false,
        }, error => error ? fail(error) : complete());
      });
      return;
    }

    // Windows
    if (isWindows()) {
      // Return after the graphical process starts, not when it closes.
      await new Promise<void>((complete, fail) => {
        const child = spawn(executablePath, args, { detached: true, stdio: 'ignore', shell: false });
        let launchError = false;
        child.once('error', error => {
          launchError = true;
          fail(error);
        });
        child.once('spawn', () => {
          child.unref();
          if (!errorReportingEnabled()) {
            complete();
            return;
          }
          void observeEarlyBrowserExit(child).then(async early => {
            if (early && !launchError) {
              // No child stderr, PID, flags, profile, exit number or signal
              // enter the report. An abnormal early exit need not be a crash.
              await reportCliError(new Error('Browser exited during startup'), 'browser-startup');
            }
            complete();
          }, () => complete());
        });
      });
      return;
    }

    throw new Error('Unsupported platform');
  } catch (error) {
    console.error(chalk.red(`Error: ${(error as Error).message}`));
    const report = reportCliError(error, 'open');
    if (report) await report;
    process.exit(1);
  }
}

export function registerOpenCommand(program: Command): void {
  program
    .command('open <version>')
    .description('Open an exact managed browser version')
    .option('--provider <name>', 'Browser provider (chromium-snapshot, firefox-mozilla, or chromium-linux-preview)', snapshotProvider)
    .option('--disable-cors', 'Disable CORS (useful for development)')
    .action(openCommand);
}
