import type { Command } from 'commander';
import { upgradeRunningChvm } from '../lib/self-upgrade.js';

export function registerUpgradeCommand(program: Command): void {
  program
    .command('upgrade')
    .allowExcessArguments(false)
    .description('Upgrade this chvm installation with its package manager')
    .action(() => {
      try {
        const { installed, previous, manager, scope } = upgradeRunningChvm(
          process.argv[1]
        );
        console.log(
          installed === previous
            ? `chvm ${installed} is already up to date (${manager}, ${scope}).`
            : `Upgraded chvm ${previous} → ${installed} (${manager}, ${scope}).`
        );
      } catch (error) {
        console.error(
          `Error: ${error instanceof Error ? error.message : 'chvm upgrade failed.'}`
        );
        process.exitCode = 1;
      }
    });
}
