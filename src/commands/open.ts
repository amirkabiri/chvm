import { errorReportingEnabled, reportCliError } from '../lib/sentry-telemetry.js';
import { observeEarlyBrowserExit } from '../lib/browser-startup-observation.js';
/**
 * open command - Open a specific Chromium version
 */

import chalk from 'chalk';
import { execFile, spawn } from 'node:child_process';
import fs from 'fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { Command } from 'commander';
import {
  getChvmHome,
  readAvailableVersions,
  readInstalledRegistry,
} from '../lib/storage.js';
import { prepareVersionToOpen } from '../lib/prepare-open.js';
import { installChromium } from './install.js';
import { firefoxMozillaProvider } from '../lib/firefox-mozilla.js';
import { findSelectedSnapshotLaunch, snapshotProvider } from '../lib/installed-executable.js';
import { isMacOSArm, isWindows } from '../lib/platform-check.js';
import { appleSiliconPreviewForHome, withAppleSiliconPreview, appleSiliconHostPin } from '../lib/apple-silicon-host-catalog.js';
import { assertWindowsHistoricalReceipt, hasWindowsHistoricalMarker, reservedWindowsHistoricalRevision,
  verifyWindowsHistoricalExecutable, windowsHistoricalPreviewEnabled, windowsHistoricalRevision,
  windowsHistoricalRow, windowsHistoricalVersion, withWindowsHistoricalPreview } from '../lib/windows-historical-preview.js';
import { assertWindowsPreviewPrivatePaths } from '../lib/windows-preview-private-paths.js';
import { verifyWindowsM70RuntimeTree } from '../lib/windows-m70-runtime-tree.js';
import { canRunIntelMacPreview } from '../lib/experimental-mac-launch.js';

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
    const hostPreview = await appleSiliconPreviewForHome(isMacOSArm(), chvmHome);
    const provider = options.provider ?? snapshotProvider;
    if (provider === firefoxMozillaProvider) {
      const { openFirefoxMozilla } = await import('../lib/firefox-open.js');
      await openFirefoxMozilla(version, chvmHome, options.disableCors);
      return;
    }
    if (provider !== snapshotProvider) {
      throw new Error('Unsupported launch provider. Use chromium-snapshot or firefox-mozilla.');
    }
    let policy: Promise<boolean> | undefined;
    const windowsEnabled = () => policy ??= windowsHistoricalPreviewEnabled();
    const requireWindowsPreview = async () => {
      if (options.disableCors) throw new Error('Windows Chromium 70 preview must retain normal browser security; --disable-cors is not permitted.');
      if (!(await windowsEnabled())) throw new Error('Windows Chromium 70 preview is unavailable or not enabled on this host.');
    };
    if (reservedWindowsHistoricalRevision(version)) await requireWindowsPreview();
    const { decodeChromiumLocatorRegistry } = await import('../lib/chromium-locator-registry.js');
    const readSnapshots = () => readInstalledRegistry(chvmHome, decodeChromiumLocatorRegistry);
    const installed = await readSnapshots();
    const versionToOpen = await prepareVersionToOpen(
      version,
      installed,
      async () => {
        const ordinary = withAppleSiliconPreview(await readAvailableVersions(chvmHome), hostPreview);
        return version === 'latest' || version === 'oldest' ? ordinary :
          withWindowsHistoricalPreview(ordinary, await windowsEnabled());
      },
      async (selector, installOptions) => {
        if (reservedWindowsHistoricalRevision(selector)) {
          await requireWindowsPreview();
          throw new Error('Install the Windows Chromium 70 preview explicitly with chvm install 587811 before opening it.');
        }
        console.log(chalk.blue(`${selector} not installed. Installing...`));
        return installChromium(selector, installOptions ?? {});
      }
    );

    const rows = installed as Record<string, unknown>;
    const reservedWindowsRevision = reservedWindowsHistoricalRevision(versionToOpen.revision);
    const windowsPreview = reservedWindowsRevision || hasWindowsHistoricalMarker(rows[versionToOpen.version]);
    if (windowsPreview) {
      await requireWindowsPreview();
      if (!reservedWindowsRevision) throw new Error('The Windows Chromium 70 preview selection is invalid.');
      if (version !== windowsHistoricalRevision && version !== windowsHistoricalVersion) {
        throw new Error('Open the Windows Chromium 70 preview by exact revision 587811 or full version 70.0.3538.0.');
      }
      assertWindowsHistoricalReceipt(versionToOpen.version, rows);
      if (!withWindowsHistoricalPreview(await readAvailableVersions(chvmHome), true).includes(windowsHistoricalRow)) {
        throw new Error('The Windows Chromium 70 preview conflicts with the ordinary Chromium catalog.');
      }
    }

    // A previously installed beta snapshot must keep preview protections even
    // when the overlay is disabled for listing and new installation.
    const priorPreview = Number(versionToOpen.version.split('.')[0]) < 93;
    const preview = isMacOSArm() && (hostPreview || priorPreview)
      ? appleSiliconHostPin(versionToOpen.version, versionToOpen.revision) : undefined;

    // Auto-install may have changed the registry. Re-read it and verify that
    // the selected label still identifies the same pinned revision.
    const latestInstalled = await readSnapshots() as Record<string, unknown>;
    if (windowsPreview) assertWindowsHistoricalReceipt(versionToOpen.version, latestInstalled);
    else if (hasWindowsHistoricalMarker(latestInstalled?.[versionToOpen.version])) {
      throw new Error('The Windows Chromium 70 preview receipt is not admitted for ordinary launch.');
    }
    const { canonicalHome, directory, executablePath } = await findSelectedSnapshotLaunch(
      versionToOpen, latestInstalled, chvmHome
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
    if (windowsPreview) {
      const installs = join(canonicalHome, 'installs');
      if (relative(resolve(chvmHome), canonicalHome) !== '' ||
          relative(installs, dirname(directory)) !== '' ||
          relative(join(directory, 'chrome.exe'), executablePath) !== '') {
        throw new Error('The Windows Chromium 70 preview requires direct managed directories.');
      }
      await assertWindowsPreviewPrivatePaths([canonicalHome, installs, directory], directory);
      await verifyWindowsM70RuntimeTree(directory);
    }
    await ensureDirectProfileDirectory(profiles);
    if (windowsPreview) await assertWindowsPreviewPrivatePaths([profiles]);
    const isolated = preview || windowsPreview;
    const profileDir = isolated ? await fs.mkdtemp(join(profiles, 'preview-')) : join(profiles, versionToOpen.version);
    if (windowsPreview) {
      await assertWindowsPreviewPrivatePaths([profileDir]);
      await verifyWindowsHistoricalExecutable(executablePath);
    }
    if (!isolated) await ensureDirectProfileDirectory(profileDir);

    const args: string[] = [`--user-data-dir=${profileDir}`];
    if (isolated) {
      console.warn('Historical Chromium preview: use trusted local test pages, not everyday browsing.');
      args.push('about:blank');
    }
    if (options.disableCors) {
      args.push('--disable-web-security');
    }

    console.log(chalk.green(`Opening Chromium ${versionToOpen.version}...`));

    // macOS
    if (isMacOSArm()) {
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
        const child = spawn(executablePath, args, {
          detached: true, stdio: 'ignore', shell: false,
          ...(windowsPreview ? {
            // This old build must not search the caller's working directory
            // or arbitrary inherited PATH entries for companion libraries.
            cwd: directory,
            env: {
              ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'path')),
              PATH: String.raw`C:\Windows\System32;C:\Windows`,
            },
          } : {}),
        });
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
    .option('--provider <name>', 'Browser provider (chromium-snapshot or firefox-mozilla)', snapshotProvider)
    .option('--disable-cors', 'Disable CORS (useful for development)')
    .action(openCommand);
}
