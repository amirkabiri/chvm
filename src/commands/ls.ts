import { reportCliError } from '../lib/sentry-telemetry.js';
import { ChromiumRegistryTooLarge } from '../lib/installed-registry-encoding.js';
/**
 * ls command - List available and installed Chromium versions
 */

import chalk from 'chalk';
import { Command } from 'commander';
import { appleSiliconPreviewForHome, catalogRowsNewestFirst, withAppleSiliconPreview } from '../lib/apple-silicon-host-catalog.js';
import { assertWindowsHistoricalReceipt, windowsHistoricalPreviewEnabled, windowsHistoricalRow, withWindowsHistoricalPreview } from '../lib/windows-historical-preview.js';
import { isMacOSArm } from '../lib/platform-check.js';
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

function tableRow(version: string, revision: string, channel: string, status: string, channelWidth = 8): string {
  return `${version.padEnd(16)}  ${revision.padEnd(16)}  ${channel.padEnd(channelWidth)}  ${status}`.trimEnd();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordedRevision(receipt: unknown): string | undefined {
  if (!isRecord(receipt) || !Object.hasOwn(receipt, 'revision')) return;
  const { revision } = receipt;
  if (typeof revision === 'string' && /^[1-9]\d*$/.test(revision)) return revision;
  return;
}

// Listing needs the registry envelope, not a claim that individual browsers
// still exist on disk. Keep parsed legacy receipt contents intact for JSON.
async function readListRegistry(home: string): Promise<Record<string, unknown>> {
  const invalid = 'Invalid installed Chromium registry (installed.json). Restore it from a known-good backup.';
  let registry: unknown;
  try {
    registry = await readInstalledRegistry(home);
  } catch (error) {
    if (error instanceof ChromiumRegistryTooLarge) throw error;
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

    const hostPreview = await appleSiliconPreviewForHome(isMacOSArm(), chvmHome);
    const ordinary = withAppleSiliconPreview(await readAvailableVersions(chvmHome), hostPreview);
    const available = withWindowsHistoricalPreview(ordinary, await windowsHistoricalPreviewEnabled());
    const installed = await readListRegistry(chvmHome);

    if (options.json) {
      console.log(JSON.stringify({ available, installed }, null, 2));
    } else {
      const catalogKeys = new Set<string>();
      if (available.length === 0) {
        console.log(chalk.yellow('No versions available. Run "chvm update" first.'));
      } else {
        console.log(chalk.bold('\nAvailable Chromium Versions:\n'));
        const channelWidth = hostPreview ? 17 : 8;
        console.log(chalk.gray(tableRow('VERSION', 'CATALOG REVISION', 'CHANNEL', 'STATUS', channelWidth)));
        console.log(chalk.gray('─'.repeat(56 + channelWidth)));

        for (const item of catalogRowsNewestFirst(available)) {
          const catalogRevision = item.chromium_main_branch_position?.toString();
          const key = item.version || catalogRevision;
          if (key) catalogKeys.add(key);
          const receipt = key && Object.hasOwn(installed, key) ? installed[key] : undefined;
          const recorded = recordedRevision(receipt);
          let previewReceiptVerified = item !== windowsHistoricalRow;
          if (item === windowsHistoricalRow && key && recorded === catalogRevision) {
            try { assertWindowsHistoricalReceipt(key, installed); previewReceiptVerified = true; } catch { /* Not a preview receipt. */ }
          }
          const status = recorded && previewReceiptVerified
            ? (recorded === catalogRevision ? chalk.green('* installed') : `recorded revision ${recorded}`)
            : '';
          console.log(tableRow(
            tableCell(item.version || '-'),
            catalogRevision ?? '-',
            tableCell(hostPreview && item.channel === 'Stable' ? 'Stable (snapshot)' : item.channel || '-'),
            status,
            channelWidth
          ));
        }
        console.log();
        if (hostPreview) {
          console.log('Stable (snapshot) is a catalog label, not an official Chrome binary. Preview marks a fallback Chromium snapshot.');
          console.log();
        }
      }

      let printedHeading = false;
      for (const [key, receipt] of Object.entries(installed)) {
        if (catalogKeys.has(key)) continue;
        const revision = recordedRevision(receipt);
        if (!revision || (key !== revision && !/^\d+\.\d+\.\d+\.\d+$/.test(key))) continue;
        if (!printedHeading) {
          console.log(chalk.bold('Recorded Chromium installs not in the cached catalog:'));
          console.log(chalk.gray(tableRow('VERSION OR KEY', 'REVISION', '', '')));
          printedHeading = true;
        }
        console.log(tableRow(key, revision, '', ''));
      }
      if (printedHeading) console.log();
    }
  } catch (error) {
    console.error(chalk.red(`Error: ${(error as Error).message}`));
    const report = reportCliError(error, 'list');
    if (report) await report;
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
