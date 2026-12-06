/**
 * Storage module - Manage JSON files and directory structure
 */

import { randomUUID } from 'node:crypto';
import { homedir } from 'os';
import { join } from 'path';
import fs from 'fs/promises';
import { existsSync } from 'fs';
import { Version } from '../manifest/shared/types';

export interface AvailableVersion {
  version: string | null;
  revision: string;
  channel: string | null;
  platform: string;
  hasVersion: boolean;
}

export interface InstalledVersion {
  revision: string;
  path: string;
  installedAt: string;
  size: number;
}

export interface InstalledVersions {
  [version: string]: InstalledVersion;
}

export interface VersionInfo {
  version: string;
  revision: string;
  path: string;
  size: number;
}

export function getChvmHome(): string {
  return process.env.CHVM_HOME || join(homedir(), '.chvm');
}

export async function ensureChvmDir(chvmHome: string): Promise<void> {
  const dirs = [
    chvmHome,
    join(chvmHome, 'installs'),
    join(chvmHome, 'profiles'),
    join(chvmHome, 'tmp'),
    join(chvmHome, 'logs'),
  ];

  for (const dir of dirs) {
    await fs.mkdir(dir, { recursive: true });
  }
}

export async function readAvailableVersions(
  chvmHome: string
): Promise<Version[]> {
  const availablePath = join(chvmHome, 'available.json');

  if (!existsSync(availablePath)) {
    return [];
  }

  const content = await fs.readFile(availablePath, 'utf8');
  return JSON.parse(content);
}

export async function writeAvailableVersions(
  chvmHome: string,
  data: AvailableVersion[]
): Promise<void> {
  const availablePath = join(chvmHome, 'available.json');
  await fs.writeFile(availablePath, JSON.stringify(data, null, 2), 'utf8');
}

// Registry bytes are untrusted until a caller validates the records it uses.
export async function readInstalledRegistry(
  chvmHome: string,
  decode: (bytes: string) => unknown = JSON.parse
): Promise<unknown> {
  const installedPath = join(chvmHome, 'installed.json');

  if (!existsSync(installedPath)) {
    return {};
  }

  const content = await fs.readFile(installedPath, 'utf8');
  return decode(content);
}

// Legacy callers still rely on the stored shape. Migrate them individually
// before changing loader behavior or what the writers accept.
export async function readInstalledVersions(chvmHome: string): Promise<InstalledVersions> {
  return (await readInstalledRegistry(chvmHome)) as InstalledVersions;
}

export async function writeInstalledVersions(
  chvmHome: string,
  data: InstalledVersions
): Promise<void> {
  const installedPath = join(chvmHome, 'installed.json');
  const existing = await fs.lstat(installedPath).catch((error: unknown) => {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) {
    throw new Error('The installed.json registry must be a direct, unshared file.');
  }

  const serialized = JSON.stringify(data, null, 2);
  const temporary = join(chvmHome, '.installed.json-' + randomUUID() + '.tmp');
  const stage = await fs.open(temporary, 'wx', 0o600);
  try {
    await stage.writeFile(serialized, 'utf8');
    await stage.close();
    // Never remove the old registry or copy over it if replacement fails.
    await fs.rename(temporary, installedPath);
  } catch (error) {
    await stage.close().catch(() => {});
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export async function addInstalledVersion(
  chvmHome: string,
  versionInfo: VersionInfo
): Promise<void> {
  const installed = await readInstalledVersions(chvmHome);

  installed[versionInfo.version] = {
    revision: versionInfo.revision,
    path: versionInfo.path,
    installedAt: new Date().toISOString(),
    size: versionInfo.size,
  };

  await writeInstalledVersions(chvmHome, installed);
}

export async function removeInstalledVersion(
  chvmHome: string,
  version: string
): Promise<void> {
  const installed = await readInstalledVersions(chvmHome);

  delete installed[version];

  await writeInstalledVersions(chvmHome, installed);
}
