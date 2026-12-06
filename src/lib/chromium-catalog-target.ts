import { join } from 'node:path';

// Cache provenance follows the selected remote catalog, not install support.
const targets = [
  'linux', 'linux_arm', 'linux_x64', 'mac', 'mac_arm',
  'win', 'win32', 'win_arm64', 'win_x64',
] as const;

type ManifestTarget = typeof targets[number];

export function getManifestTarget(
  platform = process.platform, arch = process.arch
): ManifestTarget | undefined {
  if (platform === 'linux') {
    if (arch === 'x64') return 'linux_x64';
    if (arch === 'arm' || arch === 'arm64') return 'linux_arm';
    return 'linux';
  }

  if (platform === 'darwin') {
    if (arch === 'arm64') return 'mac_arm';
    return 'mac';
  }

  if (platform === 'win32') {
    if (arch === 'x64') return 'win_x64';
    if (arch === 'arm64') return 'win_arm64';
    if (arch === 'ia32') return 'win32';
    return 'win';
  }

  return undefined;
}

function manifestFilename(target: ManifestTarget): string {
  return `available.${target}.json`;
}

export function catalogPath(home: string, target: ManifestTarget): string {
  return join(home, manifestFilename(target));
}

const scopedNames = new Set<string>(targets.map(manifestFilename));

export function includesScopedCatalog(names: string[]): boolean {
  return names.some(name => scopedNames.has(name));
}
