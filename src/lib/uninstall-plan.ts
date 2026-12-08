import fs from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { resolveVersion } from './chromium-selector.js';
import { readAvailableVersions, readInstalledRegistry } from './storage.js';

const revisionNumber = /^[1-9]\d*$/;
const fullVersion = /^\d+\.\d+\.\d+\.\d+$/;

interface UninstallPlan {
  label: string;
  revision: string;
  installName: string;
  paths: string[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function lstatIfPresent(path: string) {
  try {
    return await fs.lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

function unsafePath(): never {
  throw new Error('Unsafe Chromium uninstall path.');
}

function samePath(a: string, b: string): boolean {
  return relative(a, b) === '';
}

export async function validateUninstallStateFile(path: string): Promise<void> {
  const stat = await lstatIfPresent(path);
  if (stat && (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1)) unsafePath();
}

async function existingManagedDirectory(parent: string, name: string): Promise<string | undefined> {
  const path = join(parent, name);
  const stat = await lstatIfPresent(path);
  if (!stat) return undefined;
  if (stat.isSymbolicLink() || !stat.isDirectory()) unsafePath();
  const actual = await fs.realpath(path);
  // The whole directory and its final name must stay at the expected canonical
  // location. In particular, do not accept an alias to another managed build.
  if (!samePath(path, actual)) unsafePath();
  return actual;
}

function requireSnapshotReceipt(label: string, entry: unknown): { revision: string; path: string } {
  if ((!revisionNumber.test(label) && !fullVersion.test(label)) ||
      !record(entry) || typeof entry.path !== 'string' || !entry.path ||
      typeof entry.revision !== 'string' || !revisionNumber.test(entry.revision) ||
      (revisionNumber.test(label) && label !== entry.revision)) {
    throw new Error('Invalid selected Chromium installation record.');
  }
  return { revision: entry.revision, path: entry.path };
}

async function chooseLabel(home: string, installed: Record<string, unknown>, query: string): Promise<string> {
  if (!query.trim()) throw new Error('Provide an installed Chromium version to uninstall.');
  if (revisionNumber.test(query)) {
    // A legacy key with the same spelling is a receipt, not an override of
    // exact revision matching. Validate it before considering other matches.
    if (Object.hasOwn(installed, query)) requireSnapshotReceipt(query, installed[query]);
    const labels = Object.entries(installed).filter(([, row]) =>
      record(row) && row.revision === query
    );
    if (labels.length > 1) {
      throw new Error('Multiple installations record this revision. Select an exact catalog version instead.');
    }
    const [first] = labels;
    if (first) return first[0];
  } else if (Object.hasOwn(installed, query)) {
    return query;
  }

  const resolved = fullVersion.test(query) ? null : resolveVersion(query, await readAvailableVersions(home));
  if (resolved?.version && Object.hasOwn(installed, resolved.version) &&
      // Keep legacy catalog aliases, but don't redirect an exact revision to
      // a version label whose stored revision is different.
      !(revisionNumber.test(query) && String(resolved.chromium_main_branch_position) === query)) {
    return resolved.version;
  }

  throw new Error(`Version "${query}" is not installed.`);
}

export async function planSnapshotUninstall(configuredHome: string, home: string, query: string): Promise<UninstallPlan> {
  await validateUninstallStateFile(join(home, 'installed.json'));
  const { decodeChromiumLocatorRegistry } = await import('./chromium-locator-registry.js');
  const installed = await readInstalledRegistry(home, decodeChromiumLocatorRegistry);
  if (!record(installed)) throw new Error('Invalid installed Chromium registry.');
  const label = await chooseLabel(home, installed, query);
  const entry = requireSnapshotReceipt(label, installed[label]);

  const stored = resolve(entry.path);
  // Windows writes a bare directory, macOS writes a .app, and legacy records
  // can still contain an explicitly configured home alias or a relative path.
  const installName = [label, `${label}.app`].find(name =>
    samePath(stored, resolve(configuredHome, 'installs', name)) ||
    samePath(stored, resolve(home, 'installs', name))
  );
  if (!installName) unsafePath();

  const paths: string[] = [];
  for (const [rootName, name] of [['installs', installName], ['profiles', label], ['tmp', label]] as const) {
    const root = await existingManagedDirectory(home, rootName);
    if (!root) continue;
    const target = await existingManagedDirectory(root, name);
    if (target) paths.push(target);
  }
  return { label, revision: entry.revision, installName, paths };
}
