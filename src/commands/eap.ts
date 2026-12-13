import type { Command } from 'commander';
import { getChvmHome } from '../lib/storage.js';
import { isMacOSArm } from '../lib/platform-check.js';
import { appleSiliconHostPreviewEnabled, savedAppleSiliconPreview } from '../lib/apple-silicon-host-catalog.js';
import { saveEapChoice } from '../lib/eap-preferences.js';
import { chooseChecklist, type ChecklistItem } from '../lib/terminal-checklist.js';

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
  choose: (title: string, items: readonly ChecklistItem[]) => Promise<readonly boolean[] | undefined>;
  save: (feature: Feature, enabled: boolean) => Promise<void>;
}

export async function runEarlyAccessMenu(io: EarlyAccessMenu): Promise<void> {
  const title = 'Early Access Program';
  const items = io.features.map(feature => ({
    label: feature.label,
    description: feature.description,
    checked: feature.enabled,
    disabled: feature.unavailable ? `Unavailable: ${feature.unavailable}`
      : feature.override !== undefined ? 'environment override' : undefined,
  }));
  const editable = items.some(item => !item.disabled);
  if (!editable || !io.interactive) {
    io.write(title);
    for (const item of items) {
      io.write(`  [${item.checked ? 'x' : ' '}] ${item.label}${item.disabled ? ` (${item.disabled})` : ''}`);
      io.write('      ' + item.description);
    }
    if (io.features.some(feature => feature.override !== undefined)) {
      io.write('Unset CHVM_APPLE_SILICON_PREVIEW to change the saved setting.');
    } else if (editable) {
      io.write('Use an interactive terminal to change settings.');
    }
    return;
  }

  const selection = await io.choose(title, items);
  if (!selection) {
    io.write('No changes saved.');
    return;
  }
  const changes = items.flatMap((item, i) => {
    const choice = selection[i];
    return !item.disabled && typeof choice === 'boolean' && choice !== item.checked ? [[io.features[i], choice] as const] : [];
  });
  for (const [feature, enabled] of changes) {
    await io.save(feature.id, enabled);
    io.write(`${feature.label}: ${enabled ? 'On' : 'Off'}.`);
  }
  if (changes.length === 0) io.write('No changes to save.');
}

export function registerEapCommand(program: Command): void {
  program.command('eap')
    .description('Manage Early Access Program features')
    .allowExcessArguments(false)
    .action(async () => {
      const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== 'dumb');
      const native = isMacOSArm();
      const home = getChvmHome();
      const saved = native ? await savedAppleSiliconPreview(home) : undefined;
      const env = process.env.CHVM_APPLE_SILICON_PREVIEW;
      const override = env === '1' ? true : env === '0' ? false : undefined;
      await runEarlyAccessMenu({
        interactive,
        features: [{
          id: appleSiliconFeature,
          label: 'Historical Chromium on Apple Silicon',
          description: 'Local testing only. Chromium 50 can show a blank window; 80 can crash.',
          enabled: appleSiliconHostPreviewEnabled(native, undefined, env, saved),
          ...(native ? {} : { unavailable: 'requires an Apple Silicon Mac running native ARM64 Node' }),
          ...(native && override !== undefined ? { override } : {}),
        }],
        write: line => process.stdout.write(line + '\n'),
        choose: chooseChecklist,
        save: (feature, enabled) => saveEapChoice(home, feature, enabled),
      }).catch(() => {
        process.stderr.write('Could not open or save Early Access settings. Check your terminal and chvm home permissions.\n');
        process.exitCode = 1;
      });
    });
}
