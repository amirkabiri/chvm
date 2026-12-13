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
  ordinarySnapshotStorageContext,
  readAvailableVersions,
  readInstalledRegistry,
  type SnapshotStorageContext,
} from '../lib/storage.js';
import { prepareVersionToOpen } from '../lib/prepare-open.js';
import { installChromium } from './install.js';
import { firefoxMozillaProvider } from '../lib/firefox-mozilla.js';
import { findSelectedSnapshotLaunch, snapshotProvider } from '../lib/installed-executable.js';
import { isMacOSArm, isWindows } from '../lib/platform-check.js';
import { appleSiliconPreviewForHome, withAppleSiliconPreview, appleSiliconHostPin } from '../lib/apple-silicon-host-catalog.js';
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

/** Resolve one snapshot in one explicit namespace; do not dispatch it here. */
export async function resolveSnapshotOpen(
  version: string,
  context: SnapshotStorageContext,
  onInstall?: (selector: string) => void
) {
  const { decodeChromiumLocatorRegistry } = await import('../lib/chromium-locator-registry.js');
  // Snapshot the context before callbacks or asynchronous work can change its source.
  const selectedContext = Object.freeze({
    snapshotHome: context.snapshotHome,
    ordinaryHome: context.ordinaryHome,
  });
  const hostPreview = await appleSiliconPreviewForHome(isMacOSArm(), selectedContext.ordinaryHome);
  const readSnapshots = () => readInstalledRegistry(selectedContext.snapshotHome, decodeChromiumLocatorRegistry);
  const selected = await prepareVersionToOpen(
    version,
    await readSnapshots(),
    async () => withAppleSiliconPreview(await readAvailableVersions(selectedContext.snapshotHome), hostPreview),
    async (selector, installOptions) => {
      onInstall?.(selector);
      return installChromium(selector, installOptions ?? {}, selectedContext);
    }
  );

  // A previously installed beta snapshot keeps its launch protections even
  // when its overlay is disabled for listing and new installation.
  const priorPreview = Number(selected.version.split('.')[0]) < 93;
  const preview = isMacOSArm() && (hostPreview || priorPreview)
    ? appleSiliconHostPin(selected.version, selected.revision) : undefined;

  // A possible auto-install must be observed through this same namespace.
  const resolved = await findSelectedSnapshotLaunch(
    selected, await readSnapshots(), selectedContext.snapshotHome
  );
  return { ...resolved, selected, preview };
}

export async function openCommand(
  version: string,
  options: OpenCommandOptions
): Promise<void> {
  try {
    const chvmHome = getChvmHome();
    const provider = options.provider ?? snapshotProvider;
    if (provider === firefoxMozillaProvider) {
      const { openFirefoxMozilla } = await import('../lib/firefox-open.js');
      await openFirefoxMozilla(version, chvmHome, options.disableCors);
      return;
    }
    if (provider !== snapshotProvider) {
      throw new Error('Unsupported launch provider. Use chromium-snapshot or firefox-mozilla.');
    }
    const { canonicalHome, directory, executablePath, selected: versionToOpen, preview } =
      await resolveSnapshotOpen(version, ordinarySnapshotStorageContext(chvmHome), selector => {
        console.log(chalk.blue(`${selector} not installed. Installing...`));
      });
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
    .option('--provider <name>', 'Browser provider (chromium-snapshot or firefox-mozilla)', snapshotProvider)
    .option('--disable-cors', 'Disable CORS (useful for development)')
    .action(openCommand);
}
