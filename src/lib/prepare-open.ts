import { resolveVersion } from './mapping.js';
import type { InstalledVersions } from './storage.js';
import type { Version } from '../manifest/shared/types.js';

interface LaunchTarget {
  version: string;
  path: string;
}

const revisionPattern = /^[1-9]\d*$/;
const fullVersionPattern = /^\d+\.\d+\.\d+\.\d+$/;

export async function prepareVersionToOpen(
  query: string,
  installed: InstalledVersions,
  readAvailable: () => Promise<Version[]>,
  install: (selector: string, options?: { exactRevision: true }) => Promise<LaunchTarget>
): Promise<LaunchTarget> {
  function existing(version: string): LaunchTarget | undefined {
    if (!Object.hasOwn(installed, version)) return;
    const path = installed[version]?.path;
    if (typeof path !== 'string' || !path) {
      throw new Error('The installed Chromium record has no browser path.');
    }
    return { version, path };
  }

  if (revisionPattern.test(query)) {
    const matches = Object.keys(installed).filter(
      label => installed[label]?.revision === query
    );
    if (matches.length > 1) {
      throw new Error('Multiple installations record this revision. Select an exact catalog version instead.');
    }
    if (matches.length === 1) {
      const [label] = matches;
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
  if (position === null || !Number.isSafeInteger(position) || position <= 0) {
    throw new Error('No Chromium snapshot revision is available for ' + selected.version + '.');
  }

  const revision = String(position);
  if (installed[selected.version]?.revision === revision) {
    const match = existing(selected.version);
    if (match) return match;
  }

  // The catalog can change when the installer acquires its lock. Never
  // reinterpret this revision as a partial selector or pass a mutable label.
  return install(revision, { exactRevision: true });
}
