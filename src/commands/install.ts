/**
 * install command - Install a specific Chromium version
 */

import chalk from 'chalk';
import ora from 'ora';
import fs from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { Command } from 'commander';
import {
  getChvmHome,
  ensureChvmDir,
  readAvailableVersions,
  readInstalledRegistry,
  addInstalledVersion,
} from '../lib/storage.js';
import { createLogger } from '../lib/logger.js';
import { resolveVersion } from '../lib/mapping.js';
import {
  fetchRevisionMetadata,
  downloadWithProgress,
} from '../lib/downloader.js';
import {
  atomicInstall,
  extractZip,
  verifyAppBundle,
  calculateDirectorySize,
} from '../lib/installer.js';
import { withLock } from '../lib/lock.js';
import { chromeForTestingProvider, installChromeForTesting } from '../lib/chrome-for-testing.js';
import { firefoxMozillaProvider, installFirefoxMozilla } from '../lib/firefox-mozilla.js';
import { findSelectedSnapshotLaunch, snapshotProvider } from '../lib/installed-executable.js';
import { isMacOSArm, isWindows } from '../lib/platform-check.js';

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
  await ensureChvmDir(chvmHome);

  const logger = createLogger({
    chvmHome,
    level: options.quiet ? 'error' : 'info',
  });

  return withLock(
    chvmHome,
    async () => {
      const available = await readAvailableVersions(chvmHome);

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
      if (!Number.isSafeInteger(branchPosition) || branchPosition === null || branchPosition <= 0) {
        throw new Error(`No Chromium snapshot revision is available for ${resolved.version}.`);
      }
      const revision = String(branchPosition);
      const installKey = resolved.version || revision;
      if (typeof installKey !== 'string' || (!fullVersion.test(installKey) && installKey !== revision)) {
        throw new Error('The Chromium catalog does not name a valid snapshot installation.');
      }
      const displayVersion = resolved.version || `Revision ${revision}`;
      console.log(
        chalk.blue(
          `Resolving '${version}' -> ${displayVersion} (revision: ${revision})`
        )
      );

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
        const { directory } = await findSelectedSnapshotLaunch(
          { version: installKey, revision }, installed, chvmHome
        );
        console.log(
          chalk.yellow(`Version ${displayVersion} is already installed.`)
        );
        return { version: installKey, path: directory };
      }

      const spinner = ora('Fetching revision metadata...').start();

      const metadata = await fetchRevisionMetadata(revision);

      // Determine expected zip name based on platform
      let expectedZipName = '';
      if (isWindows()) {
        // chrome-win.zip for Win_x64
        expectedZipName = 'chrome-win.zip';
      } else if (isMacOSArm()) {
        expectedZipName = 'chrome-mac.zip';
      } else {
        throw new Error(`Unsupported platform`);
      }

      const chromeZip = metadata.items.find(item =>
        item.name.includes(expectedZipName)
      );

      if (!chromeZip) {
        throw new Error(`${expectedZipName} not found in revision`);
      }

      spinner.text = `Downloading Chromium ${displayVersion}...`;

      const tmpZip = join(chvmHome, 'tmp', `chrome-${revision}.zip`);
      await fs.mkdir(join(chvmHome, 'tmp'), { recursive: true });

      const finalPath = join(
        chvmHome,
        'installs',
        isWindows() ? installKey : `${installKey}.app`
      );

      try {
        await downloadWithProgress(chromeZip.mediaLink, tmpZip, progress => {
          spinner.text = `Downloading: ${progress.percentage}% (${Math.round(progress.downloaded / 1024 / 1024)}MB / ${Math.round(progress.total / 1024 / 1024)}MB)`;
        });

        await atomicInstall(
          async tmpDir => {
            const extractPath = join(tmpDir, 'extracted');
            spinner.text = 'Extracting zip...';
            await extractZip(tmpZip, extractPath, progress => {
              spinner.text = `Extracting: ${progress.extractedFiles} files...`;
            });

            const stagedPath = await findStagedApp(extractPath);
            spinner.text = 'Verifying installation...';
            const valid = await verifyAppBundle(stagedPath, {
              requireFullBrowser: true,
              repairMacExecutableMode: true,
            });
            if (!valid) {
              throw new Error(
                'Installation verification failed: Invalid app bundle structure'
              );
            }
            return stagedPath;
          },
          finalPath,
          chvmHome
        );
      } finally {
        await fs.unlink(tmpZip).catch(() => {});
      }

      const size = await calculateDirectorySize(finalPath);

      await addInstalledVersion(chvmHome, {
        version: installKey,
        revision: revision,
        path: finalPath,
        size,
      });

      spinner.succeed(
        chalk.green(`Installed ${displayVersion} to ${finalPath}`)
      );
      logger.info(`Installed version ${displayVersion}`);
      return { version: installKey, path: finalPath };
    },
    { timeout: 600000 }
  ); // 10 minute timeout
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
    process.exit(1);
  }
}

export function registerInstallCommand(program: Command): void {
  program
    .command('install <version>')
    .alias('i')
    .description('Install an exact browser build (Chromium snapshots by default)')
    .option('--provider <name>', 'Browser provider (chromium-snapshot, chrome-for-testing, or firefox-mozilla)', snapshotProvider)
    .option('--no-cache', 'Skip cache and download fresh')
    .option('--quiet', 'Minimal output')
    .action(installCommand);
}
