/**
 * Storage module - Manage JSON files and directory structure
 */

import { randomUUID } from 'node:crypto';
import { homedir } from 'os';
import { join, basename } from 'path';
import fs from 'fs/promises';
import { CachedChromiumCatalogTooLarge, readCachedChromiumCatalog } from './cached-chromium-catalog.js';
import { encodeInstalledRegistry, readInstalledRegistryBytes } from './installed-registry-encoding.js';
import { catalogPath, getManifestTarget, includesScopedCatalog } from './chromium-catalog-target.js';
import { assertWindowsHistoricalReceiptVacant, type windowsHistoricalMarker } from './windows-historical-preview.js';

// The ordinary on-disk cache may predate the current upstream manifest.
// Only the fields the snapshot CLI consumes are part of this boundary.
export interface CachedChromiumVersion {
  version: string;
  channel?: string | null;
  chromium_main_branch_position?: number | null;
}

export interface InstalledVersion {
  revision: string;
  path: string;
  installedAt: string;
  size: number;
  windowsHistoricalPreview?: typeof windowsHistoricalMarker;
}

type InstalledRegistry = Record<string, unknown>;

export interface VersionInfo {
  version: string;
  revision: string;
  path: string;
  size: number;
  windowsHistoricalPreview?: typeof windowsHistoricalMarker;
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

function isCachedChromiumVersion(value: unknown): value is CachedChromiumVersion {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const { version, channel, chromium_main_branch_position: position } = row;
  if (typeof version !== 'string' || (version !== '' && !version.trim()) ||
      (channel !== undefined && channel !== null && typeof channel !== 'string')) {
    return false;
  }
  if (typeof position === 'number' && Number.isSafeInteger(position) && position > 0) {
    return true;
  }
  // Keep named releases with no mapped snapshot, including the old named
  // cache format. Do not reinterpret its string revision as a branch position.
  return version !== '' && (position === null ||
    (position === undefined && typeof row.revision === 'string' && /^[1-9]\d*$/.test(row.revision)));
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

async function readCatalogFile(path: string): Promise<string | undefined> {
  try {
    return await readCachedChromiumCatalog(path);
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    if (error instanceof CachedChromiumCatalogTooLarge) {
      throw new Error(`Cached Chromium catalog (${basename(path)}) exceeds 8 MiB. Run "chvm update --force" to refresh it.`);
    }
    throw new Error(`Cannot read the cached Chromium catalog (${basename(path)}). Check permissions and run "chvm update --force".`, { cause: error });
  }
}

export async function readAvailableVersions(
  chvmHome: string
): Promise<CachedChromiumVersion[]> {
  const target = getManifestTarget();
  let path = target ? catalogPath(chvmHome, target) : undefined;
  let content = path === undefined ? undefined : await readCatalogFile(path);
  if (content === undefined) {
    // Legacy bytes have no target identity. Allow offline reads in homes
    // with no scoped catalogs, but never substitute them for a missing
    // current target once this home has started using scoped storage.
    const names = await fs.readdir(chvmHome).catch((error: unknown) => {
      if (isMissingFile(error)) return [];
      throw new Error('Cannot inspect the cached Chromium catalogs. Check the chvm home permissions.', { cause: error });
    });
    if (includesScopedCatalog(names)) return [];
    path = join(chvmHome, 'available.json');
    content = await readCatalogFile(path);
  }
  if (content === undefined || path === undefined) return [];

  const message = `Invalid cached Chromium catalog (${basename(path)}). Run "chvm update --force" to refresh it.`;
  let catalog: unknown;
  try {
    catalog = JSON.parse(content);
  } catch (error) {
    throw new Error(message, { cause: error });
  }
  if (!Array.isArray(catalog) || !catalog.every(isCachedChromiumVersion)) {
    throw new Error(message);
  }
  return catalog;
}

// Registry bytes are untrusted until a caller validates the records it uses.
export async function readInstalledRegistry(
  chvmHome: string,
  decode: (bytes: string) => unknown = JSON.parse
): Promise<unknown> {
  const installedPath = join(chvmHome, 'installed.json');

  let content: string;
  try {
    content = await readInstalledRegistryBytes(installedPath);
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw error;
  }
  return decode(content);
}

function isInstalledRegistry(value: unknown): value is InstalledRegistry {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Revalidate the bytes actually used by a writer. Unrelated legacy rows are
// opaque and survive a rewrite; they aren't asserted to be current receipts.
async function readRegistryForWrite(chvmHome: string): Promise<InstalledRegistry> {
  const { decodeChromiumLocatorRegistry } = await import('./chromium-locator-registry.js');
  const registry = await readInstalledRegistry(chvmHome, decodeChromiumLocatorRegistry);
  if (!isInstalledRegistry(registry)) {
    throw new Error('Invalid installed Chromium registry.');
  }
  return registry;
}

export async function writeInstalledVersions(
  chvmHome: string,
  data: InstalledRegistry
): Promise<void> {
  const installedPath = join(chvmHome, 'installed.json');
  const existing = await fs.lstat(installedPath).catch((error: unknown) => {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) {
    throw new Error('The installed.json registry must be a direct, unshared file.');
  }

  const serialized = encodeInstalledRegistry(data);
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

async function withAddedReceipt(
  chvmHome: string,
  versionInfo: VersionInfo
): Promise<InstalledRegistry> {
  const installed = await readRegistryForWrite(chvmHome);

  if (versionInfo.windowsHistoricalPreview !== undefined) {
    assertWindowsHistoricalReceiptVacant(installed);
    if (Object.hasOwn(installed, versionInfo.version)) throw new Error('The Windows Chromium 70 preview label is already recorded.');
  }
  const receipt: InstalledVersion = {
    revision: versionInfo.revision,
    path: versionInfo.path,
    installedAt: new Date().toISOString(),
    size: versionInfo.size,
    ...(versionInfo.windowsHistoricalPreview !== undefined ? { windowsHistoricalPreview: versionInfo.windowsHistoricalPreview } : {}),
  };
  installed[versionInfo.version] = receipt;
  return installed;
}

async function withoutReceipt(chvmHome: string, version: string): Promise<InstalledRegistry> {
  const installed = await readRegistryForWrite(chvmHome);
  delete installed[version];
  return installed;
}

// Called under the same chvm lock, before changing the browser directories.
// Keep the final writer's re-read: external changes are not covered by that lock.
export async function checkInstalledVersionAddition(chvmHome: string, version: VersionInfo): Promise<void> {
  encodeInstalledRegistry(await withAddedReceipt(chvmHome, version));
}

export async function checkInstalledVersionRemoval(chvmHome: string, version: string): Promise<void> {
  encodeInstalledRegistry(await withoutReceipt(chvmHome, version));
}

export async function addInstalledVersion(chvmHome: string, version: VersionInfo): Promise<void> {
  await writeInstalledVersions(chvmHome, await withAddedReceipt(chvmHome, version));
}

export async function removeInstalledVersion(chvmHome: string, version: string): Promise<void> {
  await writeInstalledVersions(chvmHome, await withoutReceipt(chvmHome, version));
}
