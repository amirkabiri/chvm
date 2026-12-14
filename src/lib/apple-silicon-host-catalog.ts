import packageJson from '../../package.json';
import { listAppleSiliconTrialPins, findAppleSiliconTrialPin, appleSiliconM80Alternate } from './apple-silicon-trial-pin.js';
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

export async function explicitAppleSiliconM80AlternateForHome(
  native: boolean, home: string, query: string,
): Promise<boolean> {
  if (!native || query !== appleSiliconM80Alternate.version || process.env.CHVM_APPLE_SILICON_PREVIEW === '0') return false;
  // An implicit beta EAP default does not opt a user into this alternate.
  return (await savedAppleSiliconPreview(home)) === true;
}

/** Offer the alternate only for a literal, separately admitted full version. */
export function withExactAppleSiliconAlternate(
  catalog: HostPreviewEntry[], native: boolean, query: string, enabled: boolean,
): HostPreviewEntry[] {
  if (!native) return catalog;
  const normal = catalog.some(row => isAppleSiliconAlternateIdentity(row.version, String(row.chromium_main_branch_position)))
    ? catalog.filter(row => !isAppleSiliconAlternateIdentity(row.version, String(row.chromium_main_branch_position)))
    : catalog;
  if (!enabled || query !== appleSiliconM80Alternate.version) return normal;
  return [{
    version: appleSiliconM80Alternate.version,
    chromium_main_branch_position: Number(appleSiliconM80Alternate.revision),
    appleSiliconPreview: true,
    channel: 'Preview',
  }, ...normal];
}

export function withoutAppleSiliconAlternateReceipts(
  installed: unknown, native: boolean, query: string,
): unknown {
  if (!native || query === appleSiliconM80Alternate.version ||
      typeof installed !== 'object' || installed === null || Array.isArray(installed)) return installed;
  const entries = Object.entries(installed);
  const normal = entries.filter(([label, receipt]) => {
    const revision = typeof receipt === 'object' && receipt !== null && Object.hasOwn(receipt, 'revision')
      ? (receipt as { revision?: unknown }).revision : undefined;
    return !isAppleSiliconAlternateIdentity(label, typeof revision === 'string' ? revision : '');
  });
  return normal.length === entries.length ? installed : Object.fromEntries(normal);
}

export function isAppleSiliconAlternateIdentity(version: string, revision: string): boolean {
  return version === appleSiliconM80Alternate.version || revision === appleSiliconM80Alternate.revision;
}

export function assertExactAppleSiliconAlternateSelection(
  query: string, version: string, revision: string, enabled: boolean,
): void {
  if (!isAppleSiliconAlternateIdentity(version, revision)) return;
  if (!enabled || query !== appleSiliconM80Alternate.version ||
      version !== appleSiliconM80Alternate.version || revision !== appleSiliconM80Alternate.revision) {
    throw new Error('The alternate Chromium preview requires its exact version 80.0.3971.0 and explicit Early Access.');
  }
}

/** Stored records only reference reviewed preview identities, never their path hints. */
export function appleSiliconHostPin(version: string, revision: string) {
  const pin = revision === appleSiliconM80Alternate.revision ? appleSiliconM80Alternate : findAppleSiliconTrialPin(revision);
  return pin?.version === version ? pin : undefined;
}
