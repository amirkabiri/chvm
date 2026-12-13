import { reportCliError } from '../lib/sentry-telemetry.js';
/**
 * install command - Install a specific Chromium version
 */

import chalk from 'chalk';
import ora from 'ora';
import fs from 'fs/promises';
import { existsSync } from 'fs';
import { join, relative, resolve } from 'path';
import { Command } from 'commander';
import {
  getChvmHome,
  readAvailableVersions,
  readInstalledRegistry,
  addInstalledVersion,
  checkInstalledVersionAddition,
} from '../lib/storage.js';
import { createLogger } from '../lib/logger.js';
import { resolveVersion } from '../lib/chromium-selector.js';
import { appleSiliconPreviewForHome, withAppleSiliconPreview, appleSiliconHostPin } from '../lib/apple-silicon-host-catalog.js';
import { resolveManagedAppleSiliconPython, stageManagedAppleSiliconSnapshot } from '../lib/experimental-mac-staging.js';
import {
  fetchRevisionArchive,
  downloadSnapshotArchive,
} from '../lib/downloader.js';
import {
  extractZip,
  verifyAppBundle,
  calculateDirectorySize,
  resolveWindowsAppPath,
} from '../lib/installer.js';
import { withLock } from '../lib/lock.js';
import { chromeForTestingProvider, installChromeForTesting } from '../lib/chrome-for-testing.js';
import { firefoxMozillaProvider, installFirefoxMozilla } from '../lib/firefox-mozilla.js';
import { findSelectedSnapshotLaunch, snapshotProvider } from '../lib/installed-executable.js';
import { getChromiumPlatformPrefix, isMacOSArm, isWindows } from '../lib/platform-check.js';
import { windowsChromium70Archive } from '../lib/snapshot-archive-metadata.js';
import { assertWindowsHistoricalReceipt, assertWindowsHistoricalReceiptVacant, hasWindowsHistoricalMarker, reservedWindowsHistoricalRevision, verifyWindowsHistoricalExecutable, windowsHistoricalMarker, windowsHistoricalPreviewEnabled, windowsHistoricalRevision, windowsHistoricalRow, windowsHistoricalVersion, withWindowsHistoricalPreview } from '../lib/windows-historical-preview.js';

export interface InstallCommandOptions {
  cache?: boolean;
  quiet?: boolean;
  // Internal option for a revision already pinned by another command.
  exactRevision?: boolean;
}

export interface InstalledBrowser {
  version: string;
  path: string;
}

const fullVersion = /^\d+\.\d+\.\d+\.\d+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasCode(error: unknown, code: string): boolean {
  return isRecord(error) && error.code === code;
}

async function prepareSnapshotRoot(path: string, label: 'installs' | 'tmp'): Promise<void> {
  try {
    await fs.mkdir(path);
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) throw error;
  }
  const metadata = await fs.lstat(path);
  if (!metadata.isDirectory() || relative(path, await fs.realpath(path)) !== '') {
    throw new Error(`The Chromium snapshot ${label} directory must be a direct managed directory.`);
  }
}

async function requireVacantSnapshotDestination(path: string): Promise<void> {
  try {
    await fs.lstat(path);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return;
    throw error;
  }
  throw new Error('A Chromium snapshot destination already exists without a matching receipt. Move it aside before retrying the installation.');
}

async function withSnapshotWorkspace<T>(
  parent: string,
  use: (directory: string) => Promise<T>
): Promise<T> {
  const directory = await fs.mkdtemp(join(parent, '.chvm-stage-'));
  try {
    return await use(directory);
  } finally {
    // Cleanup must neither hide an earlier failure nor prevent recording a
    // successfully promoted snapshot. Do not print filesystem paths here.
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {
      console.warn(chalk.yellow('Warning: Could not remove a temporary Chromium snapshot directory.'));
    });
  }
}

async function findStagedApp(extractPath: string): Promise<string> {
  const files = await fs.readdir(extractPath);
  if (isWindows()) {
    const directory = files.find(name => name.includes('chrome-win'));
    if (directory) return join(extractPath, directory);
    if (files.includes('chrome.exe')) return extractPath;
    throw new Error('chrome.exe or chrome-win folder not found');
  }
  if (isMacOSArm()) {
    const app = files.find(name => name.endsWith('.app'));
    if (app) return join(extractPath, app);
    const directory = join(extractPath, 'chrome-mac');
    if (existsSync(directory)) {
      const nested = (await fs.readdir(directory)).find(name =>
        name.endsWith('.app')
      );
      if (nested) return join(directory, nested);
    }
    throw new Error('App bundle not found in extracted files');
  }
  throw new Error('Unsupported platform');
}

export async function installChromium(
  version: string,
  options: InstallCommandOptions
): Promise<InstalledBrowser> {
  const chvmHome = getChvmHome();
  await fs.mkdir(chvmHome, { recursive: true });

  return withLock(
    chvmHome,
    async () => {
      const ordinary = withAppleSiliconPreview(await readAvailableVersions(chvmHome), await appleSiliconPreviewForHome(isMacOSArm(), chvmHome));
      // Offer the one Windows preview only for an explicit full label or revision.
      // Listing never changes precedence of ordinary partial/latest/oldest selectors.
      const available = version === windowsHistoricalVersion || version === windowsHistoricalRevision
        ? withWindowsHistoricalPreview(ordinary, await windowsHistoricalPreviewEnabled()) : ordinary;

      if (available.length === 0) {
        throw new Error(
          'No versions available. Please run "chvm update" first.'
        );
      }

      const resolved = options.exactRevision
        ? available.find(item => item.chromium_main_branch_position?.toString() === version)
        : resolveVersion(version, available);

      if (!resolved) {
        throw new Error(
          `Version "${version}" not found. Run "chvm ls" to see available versions.`
        );
      }

      const branchPosition = resolved.chromium_main_branch_position;
      if (typeof branchPosition !== 'number' || !Number.isSafeInteger(branchPosition) || branchPosition <= 0) {
        throw new Error(`No Chromium snapshot revision is available for ${resolved.version}.`);
      }
      const revision = String(branchPosition);
      const installKey = resolved.version || revision;
      if (typeof installKey !== 'string' || (!fullVersion.test(installKey) && installKey !== revision)) {
        throw new Error('The Chromium catalog does not name a valid snapshot installation.');
      }
      const windowsPreview = resolved === windowsHistoricalRow;
      if (reservedWindowsHistoricalRevision(revision) && !windowsPreview) {
        throw new Error('The Windows Chromium 70 preview revision is reserved. Enable the preview and resolve any catalog collision first.');
      }
      const displayVersion = resolved.version || `Revision ${revision}`;
      if (!options.quiet) {
        console.log(chalk.blue(`Resolving '${version}' -> ${displayVersion} (revision: ${revision})`));
      }

      // A matching registry label alone does not prove a usable cache entry.
      const { decodeChromiumLocatorRegistry } = await import('../lib/chromium-locator-registry.js');
      const installed = await readInstalledRegistry(chvmHome, decodeChromiumLocatorRegistry);
      if (!isRecord(installed)) throw new Error('Invalid installed Chromium registry.');
      if (Object.hasOwn(installed, installKey)) {
        const existing = installed[installKey];
        if (!isRecord(existing) || existing.revision !== revision) {
          throw new Error(
            `Installed version ${displayVersion} records a different revision; refusing to replace it. Uninstall it explicitly before installing revision ${revision}.`
          );
        }
        if (windowsPreview) assertWindowsHistoricalReceipt(installKey, installed);
        else if (hasWindowsHistoricalMarker(existing)) throw new Error('The installed Windows Chromium 70 preview receipt is invalid.');
        const { directory, executablePath } = await findSelectedSnapshotLaunch(
          { version: installKey, revision }, installed, chvmHome
        );
        if (windowsPreview) {
          if (relative(join(directory, 'chrome.exe'), executablePath) !== '') {
            throw new Error('The Windows Chromium 70 preview executable directory is invalid.');
          }
          await verifyWindowsHistoricalExecutable(executablePath);
        }
        if (options.cache === false) {
          throw new Error('--no-cache will not replace an existing Chromium snapshot. Use a fresh CHVM_HOME and run "chvm update" there.');
        }
        if (!options.quiet) {
          console.log(chalk.yellow(`Version ${displayVersion} is already installed.`));
        }
        return { version: installKey, path: directory };
      }

      if (windowsPreview) assertWindowsHistoricalReceiptVacant(installed);
      getChromiumPlatformPrefix();
      const home = await fs.realpath(chvmHome);
      const installs = join(home, 'installs');
      const tmp = join(home, 'tmp');
      const name = isWindows() ? installKey : `${installKey}.app`;
      // Keep receipt paths independent of the caller's working directory.
      const finalPath = resolve(chvmHome, 'installs', name);
      const destination = join(installs, name);

      // Allow an explicitly configured home alias, not a redirected managed root.
      // Check for an existing entry even if it is not a readable directory.
      await prepareSnapshotRoot(installs, 'installs');
      await requireVacantSnapshotDestination(destination);
      await prepareSnapshotRoot(tmp, 'tmp');

      const logger = createLogger({
        chvmHome,
        level: options.quiet ? 'error' : 'info',
      });
      const spinner = options.quiet ? undefined : ora('Fetching revision metadata...').start();
      try {
        const previewPin = resolved.appleSiliconPreview ? appleSiliconHostPin(installKey, revision) : undefined;
        if (resolved.appleSiliconPreview && !previewPin) throw new Error('Reviewed preview pin does not match the selection.');
        const previewPython = previewPin ? await resolveManagedAppleSiliconPython() : undefined;
        const archiveObject = windowsPreview ? windowsChromium70Archive() :
          (previewPin?.archive ?? await fetchRevisionArchive(revision));

        if (spinner) spinner.text = `Downloading Chromium ${displayVersion}...`;
        const size = await withSnapshotWorkspace(tmp, async downloadDir => {
          const archive = join(downloadDir, 'browser.zip');
          await downloadSnapshotArchive(archiveObject, archive, progress => {
            if (spinner) spinner.text = `Downloading: ${progress.percentage}% (${Math.round(progress.downloaded / 1024 / 1024)}MB / ${Math.round(progress.total / 1024 / 1024)}MB)`;
          });
          if (archiveObject.crc32c === undefined) {
            console.warn(chalk.yellow('Chromium snapshot archive length verified; CRC32C was unavailable.'));
          }

          // Stage beside the final path so promotion uses a rename even when
          // downloads and installs live on different filesystems. Do not copy
          // into the final name as a fallback for a failed promotion.
          return withSnapshotWorkspace(installs, async stagingDir => {
            const extractPath = join(stagingDir, 'extracted');
            if (spinner) spinner.text = 'Extracting zip...';
            let stagedPath: string;
            if (previewPython) {
              stagedPath = (await stageManagedAppleSiliconSnapshot(revision, archive, stagingDir, previewPython)).bundle;
            } else {
              await extractZip(archive, extractPath, progress => {
                if (spinner) spinner.text = `Extracting: ${progress.extractedFiles} files...`;
              });
              stagedPath = windowsPreview ? join(extractPath, 'chrome-win32') : await findStagedApp(extractPath);
            }
            if (spinner) spinner.text = 'Verifying installation...';
            const valid = await verifyAppBundle(stagedPath, {
              requireFullBrowser: true,
              repairMacExecutableMode: !previewPin,
            });
            if (!valid) {
              throw new Error(
                'Installation verification failed: Invalid app bundle structure'
              );
            }

            const candidate = isWindows() ? resolveWindowsAppPath(stagedPath) : stagedPath;
            if (windowsPreview) {
              if (relative(stagedPath, candidate) !== '') throw new Error('Unexpected Windows preview archive layout.');
              await prepareSnapshotRoot(stagedPath, 'installs');
              await verifyWindowsHistoricalExecutable(join(stagedPath, 'chrome.exe'));
            }
            const bytes = await calculateDirectorySize(candidate);
            // The chvm lock covers cooperating writers. These are structural
            // checks, not a no-race guarantee against other filesystem actors.
            await requireVacantSnapshotDestination(destination);
            await checkInstalledVersionAddition(chvmHome, { version: installKey, revision, path: finalPath, size: bytes,
              windowsHistoricalPreview: windowsPreview ? windowsHistoricalMarker : undefined });
            await fs.rename(candidate, destination);
            return bytes;
          });
        });

        try {
          await addInstalledVersion(chvmHome, { version: installKey, revision, path: finalPath, size,
            windowsHistoricalPreview: windowsPreview ? windowsHistoricalMarker : undefined });
        } catch (cause) {
          throw new Error(
            `Chromium was staged at "installs/${name}", but its receipt could not be saved. Check installed.json and move the unrecorded directory aside before retrying.`,
            { cause }
          );
        }
        spinner?.succeed(chalk.green(`Installed ${displayVersion} to ${finalPath}`));
        logger.info(`Installed version ${displayVersion}`);
      } finally {
        spinner?.stop();
      }
      return { version: installKey, path: finalPath };
    },
    // Ten-minute budget for scheduled lock retries, not the install itself.
    { maxScheduledWaitMs: 600_000 }
  );
}

export async function installCommand(
  version: string,
  options: InstallCommandOptions & { provider?: string }
): Promise<void> {
  try {
    const provider = options.provider ?? snapshotProvider;
    if (provider === chromeForTestingProvider) {
      if (options.cache === false) {
        throw new Error('The Chrome for Testing preview does not support --no-cache. Use a fresh CHVM_HOME.');
      }
      const result = await installChromeForTesting(version, getChvmHome());
      if (!options.quiet) console.log('Installed Chrome for Testing ' + result.versionLabel + ' at ' + result.executablePath);
      return;
    }
    if (provider === firefoxMozillaProvider) {
      if (options.cache === false) {
        throw new Error('The Mozilla Firefox preview does not support --no-cache. Use a fresh CHVM_HOME.');
      }
      const result = await installFirefoxMozilla(version, getChvmHome());
      if (!options.quiet) console.log('Installed Mozilla Firefox ' + result.versionLabel + ' at ' + result.executablePath);
      return;
    }
    if (provider !== snapshotProvider) {
      throw new Error('Unsupported provider. Use chromium-snapshot, chrome-for-testing, or firefox-mozilla.');
    }
    await installChromium(version, options);
  } catch (error) {
    console.error(chalk.red(`Error: ${(error as Error).message}`));
    const report = reportCliError(error, 'install');
    if (report) await report;
    process.exit(1);
  }
}

export function registerInstallCommand(program: Command): void {
  program
    .command('install <version>')
    .alias('i')
    .description('Install an exact browser build (Chromium snapshots by default)')
    .option('--provider <name>', 'Browser provider (chromium-snapshot, chrome-for-testing, or firefox-mozilla)', snapshotProvider)
    .option('--no-cache', 'Require a fresh Chromium snapshot install; will not replace an existing install (unsupported for preview providers)')
    .option('--quiet', 'Minimal output')
    .action(installCommand);
}
