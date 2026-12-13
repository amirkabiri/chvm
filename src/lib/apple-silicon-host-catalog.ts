import packageJson from '../../package.json';
import { listAppleSiliconTrialPins, findAppleSiliconTrialPin } from './apple-silicon-trial-pin.js';
import type { CachedChromiumVersion } from './storage.js';
import { readEapChoice } from './eap-preferences.js';

export interface HostPreviewEntry extends CachedChromiumVersion {
  readonly appleSiliconPreview?: true;
}

export function appleSiliconHostPreviewEnabled(
  nativeAppleSilicon: boolean, version: string = packageJson.version,
  optIn: string | undefined = process.env.CHVM_APPLE_SILICON_PREVIEW,
  saved?: boolean,
): boolean {
  if (!nativeAppleSilicon) return false;
  if (optIn === '0' || optIn === '1') return optIn === '1';
  return saved ?? /^\d+\.\d+\.\d+-beta\.pr[1-9]\d*\.g[a-f0-9]{40}$/.test(version);
}

export async function savedAppleSiliconPreview(home: string): Promise<boolean | undefined> {
  try {
    return await readEapChoice(home, 'apple-silicon-chromium');
  } catch {
    // A missing, unreadable, or invalid preference must never opt in.
    return;
  }
}

export async function appleSiliconPreviewForHome(native: boolean, home: string): Promise<boolean> {
  if (!native) return false;
  const env = process.env.CHVM_APPLE_SILICON_PREVIEW;
  return appleSiliconHostPreviewEnabled(true, undefined, env,
    env === '0' || env === '1' ? undefined : await savedAppleSiliconPreview(home));
}

const major = (version: string): number => Number(version.split('.')[0]);

/** Add missing milestones without rewriting the regular cache or replacing its labels. */
export function withAppleSiliconPreview(
  catalog: CachedChromiumVersion[], nativeAppleSilicon: boolean,
): HostPreviewEntry[] {
  if (!nativeAppleSilicon) return catalog;
  const present = new Set(catalog.map(row => major(row.version)));
  const missing: HostPreviewEntry[] = listAppleSiliconTrialPins()
    .filter(pin => !present.has(pin.milestone))
    .map(pin => ({
      version: pin.version, channel: 'Preview',
      chromium_main_branch_position: Number(pin.revision),
      appleSiliconPreview: true,
    }));
  return [...catalog, ...missing].sort((a, b) => major(b.version) - major(a.version));
}

/** Order only the human table. Keep legacy labels and equal versions in input order. */
export function catalogRowsNewestFirst<T extends CachedChromiumVersion>(rows: readonly T[]): T[] {
  const versionKey = (value: string) =>
    /^\d{1,9}(?:\.\d{1,9}){3}$/.test(value) ? value.split('.').map(Number) : null;
  return rows.map(row => ({ row, key: versionKey(row.version) })).sort((a, b) => {
    if (!a.key) return b.key ? 1 : 0;
    if (!b.key) return -1;
    for (let i = 0; i < 4; i++) {
      const difference = b.key[i] - a.key[i];
      if (difference !== 0) return difference;
    }
    return 0;
  }).map(({ row }) => row);
}

/** Stored records only reference reviewed preview identities, never their path hints. */
export function appleSiliconHostPin(version: string, revision: string) {
  const pin = findAppleSiliconTrialPin(revision);
  return pin?.version === version ? pin : undefined;
}
