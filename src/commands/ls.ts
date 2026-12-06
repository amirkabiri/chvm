/**
 * ls command - List available and installed Chromium versions
 */

import chalk from 'chalk';
import { Command } from 'commander';
import {
  getChvmHome,
  ensureChvmDir,
  readAvailableVersions,
  readInstalledRegistry,
} from '../lib/storage.js';

export interface LsCommandOptions {
  json?: boolean;
}

// Keep cached text on a single table row; --json keeps the original data.
function tableCell(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '?');
}

function tableRow(version: string, revision: string, channel: string, status: string): string {
  return `${version.padEnd(16)}  ${revision.padEnd(16)}  ${channel.padEnd(8)}  ${status}`.trimEnd();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Listing needs the registry envelope, not a claim that individual browsers
// still exist on disk. Keep parsed legacy receipt contents intact for JSON.
async function readListRegistry(home: string): Promise<Record<string, unknown>> {
  const invalid = 'Invalid installed Chromium registry (installed.json). Restore it from a known-good backup.';
  let registry: unknown;
  try {
    registry = await readInstalledRegistry(home);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(invalid);
    if (isRecord(error) && error.code === 'ENOENT') return {};
    throw new Error('Cannot read the installed Chromium registry (installed.json). Check file access and permissions.');
  }
  if (!isRecord(registry)) throw new Error(invalid);
  return registry;
}

export async function lsCommand(options: LsCommandOptions): Promise<void> {
  try {
    const chvmHome = getChvmHome();
    await ensureChvmDir(chvmHome);

    const available = await readAvailableVersions(chvmHome);
    const installed = await readListRegistry(chvmHome);

    if (options.json) {
      console.log(JSON.stringify({ available, installed }, null, 2));
    } else {
      if (available.length === 0) {
        console.log(
          chalk.yellow('No versions available. Run "chvm update" first.')
        );
        return;
      }

      console.log(chalk.bold('\nAvailable Chromium Versions:\n'));
      console.log(chalk.gray(tableRow('VERSION', 'CATALOG REVISION', 'CHANNEL', 'STATUS')));
      console.log(chalk.gray('─'.repeat(64)));

      for (const item of available) {
        const catalogRevision = item.chromium_main_branch_position?.toString();
        const key = item.version || catalogRevision;
        const receipt = key && Object.hasOwn(installed, key) ? installed[key] : undefined;
        const recorded = isRecord(receipt) && Object.hasOwn(receipt, 'revision') ? receipt.revision : undefined;
        const status = typeof recorded === 'string' && /^[1-9]\d*$/.test(recorded)
          ? (recorded === catalogRevision ? chalk.green('* installed') : `recorded revision ${recorded}`)
          : '';
        console.log(tableRow(
          tableCell(item.version || '-'),
          catalogRevision ?? '-',
          tableCell(item.channel || '-'),
          status
        ));
      }
      console.log();
    }
  } catch (error) {
    console.error(chalk.red(`Error: ${(error as Error).message}`));
    process.exit(1);
  }
}

export function registerLsCommand(program: Command): void {
  program
    .command('ls')
    .description('List available and installed Chromium versions')
    .option('--json', 'Output in JSON format')
    .action(lsCommand);
}
