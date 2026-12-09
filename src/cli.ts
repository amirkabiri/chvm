#!/usr/bin/env node

/**
 * CHVM - Chromium Version Manager
 * Entry point for CLI
 */

import { Command } from 'commander';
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

import { setupReleaseNotice } from './lib/release-notice-cli.js';

const checkReleaseNotice = setupReleaseNotice(__filename, packageJson.version);

const program = new Command();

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

// Show help if no command provided
if (process.argv.length === 2) {
  program.outputHelp();
  process.exit(0);
}

if (checkReleaseNotice) {
  program.hook('preAction', (_program, command) => {
    checkReleaseNotice(command.name());
  });
  program.parse();
}
