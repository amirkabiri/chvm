import type { Command } from 'commander';
import { upgradeRunningChvm } from '../lib/self-upgrade.js';
import { reportCliError } from '../lib/sentry-telemetry.js';

export function registerUpgradeCommand(program: Command): void {
  program
    .command('upgrade')
    .allowExcessArguments(false)
    .description('Upgrade this chvm installation with its package manager')
    .action((): void | Promise<void> => {
      try {
        const { installed, previous, manager, scope } = upgradeRunningChvm(
          process.argv[1]
        );
        console.log(
          installed === previous
            ? `chvm ${installed} is already up to date (${manager}, ${scope}).`
            : `Upgraded chvm ${previous} → ${installed} (${manager}, ${scope}).`
        );
        return;
      } catch (error) {
        console.error(
          `Error: ${error instanceof Error ? error.message : 'chvm upgrade failed.'}`
        );
        process.exitCode = 1;
        return reportCliError(error, 'upgrade')?.then(() => undefined);
      }
    });
}
