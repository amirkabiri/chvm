#!/usr/bin/env node

/**
 * CHVM - Chromium Version Manager
 * Entry point for CLI
 */

import { Command, CommanderError } from 'commander';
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
import { registerFeedbackCommand } from './commands/feedback.js';
import { errorReportingEnabled, reportCliError } from './lib/sentry-telemetry.js';
import { setupReleaseNotice } from './lib/release-notice-cli.js';

const checkReleaseNotice = setupReleaseNotice(__filename, packageJson.version);
const program = new Command();
const reporting =
  checkReleaseNotice !== undefined && errorReportingEnabled();
// Commander copies this setting when each subcommand is created.
if (reporting) program.exitOverride();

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
registerUpdateCommand(program);
registerInstallCommand(program);
registerOpenCommand(program);
registerUninstallCommand(program);
registerWhichCommand(program);
registerDetectCommand(program);
registerResearchCommand(program);
registerUpgradeCommand(program);
registerFeedbackCommand(program);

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
