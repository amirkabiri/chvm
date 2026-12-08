import { resolveVersion } from './chromium-selector.js';
import { parseLocatorReceipt } from './installed-executable.js';
import type { CachedChromiumVersion } from './storage.js';

interface LaunchSelection {
  version: string;
  revision: string;
}

const revisionPattern = /^[1-9]\d*$/;
const fullVersionPattern = /^\d+\.\d+\.\d+\.\d+$/;

function isRegistry(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function prepareVersionToOpen(
  query: string,
  installed: unknown,
  readAvailable: () => Promise<CachedChromiumVersion[]>,
  install: (selector: string, options?: { exactRevision: true }) => Promise<{ version: string }>
): Promise<LaunchSelection> {
  if (!isRegistry(installed)) throw new Error('Invalid installed Chromium registry.');
  const records = installed;

  function hasRevision(value: unknown, revision: string): boolean {
    return isRegistry(value) && Object.hasOwn(value, 'revision') && value.revision === revision;
  }

  function existing(version: string): LaunchSelection | undefined {
    if (!Object.hasOwn(records, version)) return;
    const { revision } = parseLocatorReceipt(version, records[version]);
    return { version, revision };
  }

  if (revisionPattern.test(query)) {
    const matches = Object.entries(records)
      .filter(([, value]) => hasRevision(value, query))
      .map(([label]) => label);
    if (matches.length > 1) {
      throw new Error('Multiple installations record this revision. Select an exact catalog version instead.');
    }
    const [label] = matches;
    if (label !== undefined) {
      if (label !== query && !fullVersionPattern.test(label)) {
        throw new Error('The installed Chromium record has an invalid version label.');
      }
      const exactRevision = existing(label);
      if (exactRevision) return exactRevision;
    }
  } else {
    const exactLabel = existing(query);
    if (exactLabel) return exactLabel;
  }

  // Preserve the current latest/oldest/partial selector behavior, but pin the
  // result to an actual revision before choosing an installation to open.
  const selected = resolveVersion(query, await readAvailable());
  if (!selected) {
    throw new Error('Version "' + query + '" not found. Run "chvm ls" to see available versions.');
  }
  const position = selected.chromium_main_branch_position;
  if (typeof position !== 'number' || !Number.isSafeInteger(position) || position <= 0) {
    throw new Error('No Chromium snapshot revision is available for ' + selected.version + '.');
  }

  const revision = String(position);
  if (Object.hasOwn(records, selected.version) && hasRevision(records[selected.version], revision)) {
    const match = existing(selected.version);
    if (match) return match;
  }

  // The catalog can change when the installer acquires its lock. Never
  // reinterpret this revision as a partial selector or pass a mutable label.
  const target = await install(revision, { exactRevision: true });
  return { version: target.version, revision };
}
