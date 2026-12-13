#!/usr/bin/env node

/**
 * CHVM - Chromium Version Manager
 * Entry point for CLI
 */

import { Command, CommanderError } from 'commander';
import chalk from 'chalk';
import {
  registerLsCommand,
  registerUpdateCommand,
  registerInstallCommand,
  registerOpenCommand,
  registerUninstallCommand,
  registerWhichCommand,
} from './commands/index.js';
import packageJson from '../package.json';
import { registerDetectCommand } from './commands/detect.js';
import { registerUpgradeCommand } from './commands/upgrade.js';
import { registerResearchCommand } from './commands/research.js';
import { registerEapCommand } from './commands/eap.js';
import { registerFeedbackCommand } from './commands/feedback.js';
import { errorReportingEnabled, reportCliError } from './lib/sentry-telemetry.js';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import {
  commandDiagnostic,
  isDiagnosticCommand,
  recordCommandDiagnostic,
} from './lib/command-diagnostics.js';
import { setupReleaseNotice } from './lib/release-notice-cli.js';
import { getChvmHome } from './lib/storage.js';

const checkReleaseNotice = setupReleaseNotice(__filename, packageJson.version);
const program = new Command();
const reporting =
  checkReleaseNotice !== undefined && errorReportingEnabled();
// Commander copies this setting when each subcommand is created.
if (reporting) program.exitOverride();

// Observe a tracked top-level invocation from dispatch to process exit. Recording
// on exit also covers existing handlers that call process.exit(1) directly.
program.hook('preAction', (_program, command) => {
  const name = command.name();
  if (command.parent !== program || !isDiagnosticCommand(name)) return;
  try {
    const started = performance.now();
    const home = resolve(getChvmHome());
    process.once('exit', code => {
      const row = commandDiagnostic(name, performance.now() - started, code);
      if (row) recordCommandDiagnostic(home, row);
    });
  } catch {
    // An unavailable diagnostic path must not change how the command runs.
  }
});

program
  .name('chvm')
  .description(
    'Chromium Version Manager - Install pinned browser builds for compatibility testing'
  )
  .version(packageJson.version);

// Help command (default)
program
  .command('help', { isDefault: false })
  .description('Show help information')
  .action(() => {
    program.outputHelp();
  });

// Register all commands
registerLsCommand(program);
registerUpdateCommand(program, async result => {
  if (result.ok) return;
  console.error(chalk.red(`Error: ${(result.error as Error).message}`));
  const report = reportCliError(result.error, 'update');
  if (report) await report;
  // Preserve update's explicit failure exit and existing exit-time cleanup.
  process.exit(1);
});
registerInstallCommand(program);
registerOpenCommand(program);
registerUninstallCommand(program);
registerWhichCommand(program);
registerDetectCommand(program);
registerResearchCommand(program);
registerUpgradeCommand(program);
registerFeedbackCommand(program);
registerEapCommand(program);

if (checkReleaseNotice) {
  program.hook('preAction', (_program, command) => {
    checkReleaseNotice(command.name());
  });
}

// Show help if no command provided
if (process.argv.length === 2) {
  program.outputHelp();
  process.exit(0);
}

if (reporting) {
  const fatal = async (error: unknown) => {
    // Keep an unexpected error visible even if the SDK or network fails.
    console.error(error);
    await reportCliError(error, 'fatal');
    process.exit(1);
  };
  process.once('uncaughtException', error => { void fatal(error); });
  void program.parseAsync().catch(async (error: unknown) => {
    if (error instanceof CommanderError) {
      // Commander already printed this error (or success/help output).
      if (error.exitCode !== 0) await reportCliError(error, 'arguments');
      process.exit(error.exitCode);
    }
    await fatal(error);
  });
} else if (checkReleaseNotice) {
  program.parse();
}
