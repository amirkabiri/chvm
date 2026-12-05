/**
 * open command - Open a specific Chromium version
 */

import chalk from 'chalk';
import { exec } from 'child_process';
import fs from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { Command } from 'commander';
import {
  getChvmHome,
  ensureChvmDir,
  readAvailableVersions,
  readInstalledVersions,
} from '../lib/storage.js';
import { prepareVersionToOpen } from '../lib/prepare-open.js';
import { installChromium } from './install.js';
import { resolveWindowsAppPath } from '../lib/installer.js';
import { isMacOSArm, isWindows } from '../lib/platform-check.js';

export interface OpenCommandOptions {
  disableCors?: boolean;
}

export async function openCommand(
  version: string,
  options: OpenCommandOptions
): Promise<void> {
  try {
    const chvmHome = getChvmHome();
    await ensureChvmDir(chvmHome);

    const installed = await readInstalledVersions(chvmHome);
    const versionToOpen = await prepareVersionToOpen(
      version,
      installed,
      () => readAvailableVersions(chvmHome),
      async (selector, installOptions) => {
        console.log(chalk.blue(`${selector} not installed. Installing...`));
        return installChromium(selector, installOptions ?? {});
      }
    );

    if (options.disableCors) {
      console.log(
        chalk.yellow(
          '⚠️  WARNING: Running with --disable-web-security. This is insecure and should only be used for development.'
        )
      );
    }

    // Prepare profile directory
    const profileDir = join(chvmHome, 'profiles', versionToOpen.version);
    await fs.mkdir(profileDir, { recursive: true });

    const args: string[] = [`--user-data-dir=${profileDir}`];
    if (options.disableCors) {
      args.push('--disable-web-security');
    }

    console.log(chalk.green(`Opening Chromium ${versionToOpen.version}...`));

    // macOS
    if (isMacOSArm()) {
      const execPath = join(
        versionToOpen.path,
        'Contents',
        'MacOS',
        'Chromium'
      );
      if (!existsSync(execPath)) {
        throw new Error(`Chromium executable not found at ${execPath}`);
      }

      const command = `open -a "${versionToOpen.path}" --args ${args.join(' ')}`;
      exec(command, error => {
        if (error) {
          console.error(chalk.red(`Failed to open: ${error.message}`));
          process.exit(1);
        }
      });
      return;
    }

    // Windows
    if (isWindows()) {
      const winAppDir = resolveWindowsAppPath(versionToOpen.path);
      const exePath = join(winAppDir, 'chrome.exe');

      if (!existsSync(exePath)) {
        throw new Error(`chrome.exe not found at ${exePath}`);
      }

      const command = `"${exePath}" ${args.join(' ')}`;
      exec(command, error => {
        if (error) {
          console.error(chalk.red(`Failed to open: ${error.message}`));
        }
      });

      return;
    }

    throw new Error('Unsupported platform');
  } catch (error) {
    console.error(chalk.red(`Error: ${(error as Error).message}`));
    process.exit(1);
  }
}

export function registerOpenCommand(program: Command): void {
  program
    .command('open <version>')
    .description('Open a specific Chromium version')
    .option('--disable-cors', 'Disable CORS (useful for development)')
    .action(openCommand);
}
