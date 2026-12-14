import { reportCliError } from '../lib/sentry-telemetry.js';
/**
 * uninstall command - Uninstall a specific Chromium version
 */

import chalk from 'chalk';
import ora from 'ora';
import fs from 'fs/promises';
import { join } from 'path';
import { Command } from 'commander';
import { checkInstalledVersionRemoval, getChvmHome, removeInstalledVersion } from '../lib/storage.js';
import { withLock } from '../lib/lock.js';
import { planSnapshotUninstall, validateUninstallStateFile } from '../lib/uninstall-plan.js';
import { isMacOSArm } from '../lib/platform-check.js';
import { assertExactAppleSiliconAlternateSelection } from '../lib/apple-silicon-host-catalog.js';

export interface UninstallCommandOptions {
  force?: boolean;
}

export async function uninstallCommand(
  version: string,
  _options: UninstallCommandOptions
): Promise<void> {
  try {
    const configuredHome = getChvmHome();
    const home = await fs.realpath(configuredHome).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') throw new Error(`Version "${version}" is not installed.`);
      throw error;
    });

    // Reject unsafe requests without creating state. Recheck after acquiring
    // the lock, which serializes chvm but cannot protect against unrelated
    // concurrent changes to the managed filesystem.
    const preview = await planSnapshotUninstall(configuredHome, home, version);
    // Allow literal cleanup after the preview has been disabled.
    if (isMacOSArm()) assertExactAppleSiliconAlternateSelection(version, preview.label, preview.revision, true);
    await validateUninstallStateFile(join(home, 'chvm.lock'));
    await withLock(home, async () => {
      const plan = await planSnapshotUninstall(configuredHome, home, version);
      if (isMacOSArm()) assertExactAppleSiliconAlternateSelection(version, plan.label, plan.revision, true);
      if (preview.label !== plan.label || preview.revision !== plan.revision ||
          preview.installName !== plan.installName) {
        throw new Error('Chromium installation selection changed. Retry with an exact selector.');
      }

      await validateUninstallStateFile(join(home, 'installed.json'));
      await checkInstalledVersionRemoval(home, plan.label);
      const spinner = ora(`Uninstalling ${plan.label}...`).start();
      for (const path of plan.paths) {
        await fs.rm(path, { recursive: true, force: true });
      }
      await validateUninstallStateFile(join(home, 'installed.json'));
      await removeInstalledVersion(home, plan.label);
      spinner.succeed(chalk.green(`Uninstalled ${plan.label}`));
    });
  } catch (error) {
    console.error(chalk.red(`Error: ${(error as Error).message}`));
    const report = reportCliError(error, 'uninstall');
    if (report) await report;
    process.exit(1);
  }
}

export function registerUninstallCommand(program: Command): void {
  program
    .command('uninstall <version>')
    .description('Uninstall a specific Chromium version')
    .option('--force', 'Compatibility flag; does not bypass uninstall validation')
    .action(uninstallCommand);
}
