import { resolveVersion } from './mapping.js';
import type { InstalledVersions } from './storage.js';
import type { Version } from '../manifest/shared/types.js';

interface LaunchTarget {
  version: string;
  path: string;
}

export async function prepareVersionToOpen(
  query: string,
  installed: InstalledVersions,
  readAvailable: () => Promise<Version[]>,
  install: (exactVersion: string) => Promise<LaunchTarget>
): Promise<LaunchTarget> {
  function existing(version: string): LaunchTarget | undefined {
    if (!Object.hasOwn(installed, version)) return;
    const path = installed[version]?.path;
    if (typeof path !== 'string' || !path) {
      throw new Error(`Installed version ${version} has no browser path.`);
    }
    return { version, path };
  }

  const exact = existing(query);
  if (exact) return exact;
  const selected = resolveVersion(query, await readAvailable());
  if (!selected) {
    throw new Error(`Version "${query}" not found. Run "chvm ls" to see available versions.`);
  }

  return existing(selected.version) ?? install(selected.version);
}
