import { createInterface } from 'node:readline';
import type { Command } from 'commander';
import { getChvmHome } from '../lib/storage.js';
import { isMacOSArm } from '../lib/platform-check.js';
import { appleSiliconHostPreviewEnabled, savedAppleSiliconPreview } from '../lib/apple-silicon-host-catalog.js';
import { saveEapChoice } from '../lib/eap-preferences.js';

export const appleSiliconFeature = 'apple-silicon-chromium' as const;
type Feature = typeof appleSiliconFeature;
interface EarlyAccessMenu {
  interactive: boolean;
  features: readonly {
    id: Feature;
    label: string;
    description: string;
    unavailable?: string;
    override?: boolean;
    enabled: boolean;
  }[];
  write: (line: string) => void;
  ask: () => Promise<string | undefined>;
  save: (feature: Feature, enabled: boolean) => Promise<void>;
}

export async function runEarlyAccessMenu(io: EarlyAccessMenu): Promise<void> {
  io.write('Early Access Program');
  for (const [index, feature] of io.features.entries()) {
    const state = feature.unavailable
      ? `Unavailable: ${feature.unavailable}`
      : `${feature.enabled ? 'On' : 'Off'}${feature.override !== undefined ? ' (environment override)' : ''}`;
    io.write(`  ${index + 1}. ${feature.label} [${state}]`);
    io.write(`     ${feature.description}`);
  }
  if (!io.features.some(feature => !feature.unavailable && feature.override === undefined)) {
    if (io.features.some(feature => feature.override !== undefined)) {
      io.write('Unset CHVM_APPLE_SILICON_PREVIEW to change the saved setting.');
    }
    return;
  }
  if (!io.interactive) {
    io.write('Use an interactive terminal to change settings.');
    return;
  }
  const answer = (await io.ask())?.trim();
  if (!answer) return;
  const selected = /^[1-9]\d{0,2}$/.test(answer) ? io.features[Number(answer) - 1] : undefined;
  if (!selected || selected.unavailable || selected.override !== undefined) {
    io.write('That feature cannot be changed. Nothing was saved.');
    return;
  }
  await io.save(selected.id, !selected.enabled);
  io.write(`${selected.label}: ${selected.enabled ? 'Off' : 'On'}.`);
}

export function registerEapCommand(program: Command): void {
  program.command('eap')
    .description('Manage Early Access Program features')
    .allowExcessArguments(false)
    .action(async () => {
      const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
      const native = isMacOSArm();
      const home = getChvmHome();
      const saved = native ? await savedAppleSiliconPreview(home) : undefined;
      const env = process.env.CHVM_APPLE_SILICON_PREVIEW;
      const override = env === '1' ? true : env === '0' ? false : undefined;
      // The terminal is opened only if the menu actually asks a question.
      await runEarlyAccessMenu({
        interactive,
        features: [{
          id: appleSiliconFeature,
          label: 'Historical Chromium on Apple Silicon',
          description: 'Use older builds with ls, install, and open. Local testing only; 50 can show a blank window and 80 can crash.',
          enabled: appleSiliconHostPreviewEnabled(native, undefined, env, saved),
          ...(native ? {} : { unavailable: 'requires an Apple Silicon Mac running native ARM64 Node' }),
          ...(native && override !== undefined ? { override } : {}),
        }],
        write: line => process.stdout.write(line + '\n'),
        ask: () => new Promise(resolveAnswer => {
          const terminal = createInterface({ input: process.stdin, output: process.stdout });
          terminal.once('close', () => resolveAnswer(undefined));
          terminal.once('SIGINT', () => terminal.close());
          terminal.question('Enter a feature number to toggle it, or press Enter to exit: ', answer => {
            resolveAnswer(answer);
            terminal.close();
          });
        }),
        save: (feature, enabled) => saveEapChoice(home, feature, enabled),
      }).catch(() => {
        process.stderr.write('Could not save Early Access settings. Check your chvm home permissions.\n');
        process.exitCode = 1;
      });
    });
}
