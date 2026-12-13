import { constants } from 'node:fs';
import { access, lstat, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isMacOSArm, isWindows } from './platform-check.js';
import { assertWindowsHistoricalReceipt, hasWindowsHistoricalMarker, reservedWindowsHistoricalRevision, verifyWindowsHistoricalExecutable, windowsHistoricalPreviewEnabled } from './windows-historical-preview.js';

export const snapshotProvider = 'chromium-snapshot' as const;
const fullVersion = /^\d+\.\d+\.\d+\.\d+$/;
const revisionNumber = /^[1-9]\d*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

declare const catalogVersionBrand: unique symbol;
declare const snapshotRevisionBrand: unique symbol;
type CatalogVersion = string & { readonly [catalogVersionBrand]: true };
type SnapshotRevision = string & { readonly [snapshotRevisionBrand]: true };

type ExactSelector =
  | { readonly kind: 'catalog-version'; readonly value: CatalogVersion }
  | { readonly kind: 'revision'; readonly value: SnapshotRevision };

interface LocatorReceipt {
  readonly revision: SnapshotRevision;
  readonly path: string;
}

function isCatalogVersion(value: string): value is CatalogVersion {
  return fullVersion.test(value);
}

function isSnapshotRevision(value: string): value is SnapshotRevision {
  return revisionNumber.test(value);
}

function parseExactSelector(query: string): ExactSelector {
  if (isCatalogVersion(query)) return { kind: 'catalog-version', value: query };
  if (isSnapshotRevision(query)) return { kind: 'revision', value: query };
  throw new Error('Provide an exact installed Chromium revision or full four-part catalog version.');
}

export function parseLocatorReceipt(label: string, record: unknown): LocatorReceipt {
  if (!isRecord(record) || typeof record.revision !== 'string' ||
    !isSnapshotRevision(record.revision) || typeof record.path !== 'string' ||
    !record.path || (!isCatalogVersion(label) && label !== record.revision)) {
    throw new Error('The installed Chromium record is invalid.');
  }
  return { revision: record.revision, path: record.path };
}

function isWithin(parent: string, child: string): boolean {
  const fromParent = relative(parent, child);
  return Boolean(fromParent) && !isAbsolute(fromParent) &&
    fromParent !== '..' && !fromParent.startsWith('..' + sep);
}

export interface InstalledExecutable {
  schemaVersion: 1;
  provider: typeof snapshotProvider;
  versionLabel: string;
  revision: string;
  executablePath: string;
}

export async function findInstalledExecutable(
  query: string,
  installed: unknown,
  home: string
): Promise<InstalledExecutable> {
  const mac = isMacOSArm();
  if (!mac && !isWindows()) {
    throw new Error('Managed Chromium snapshots support only macOS Apple Silicon and Windows x64.');
  }
  const selector = parseExactSelector(query);
  if (!isRecord(installed)) {
    throw new Error('Invalid installed Chromium registry.');
  }

  // Resolve from the stored installation, never from the mutable catalog.
  const matches = Object.entries(installed).filter(([label, record]) =>
    selector.kind === 'catalog-version' ? label === selector.value :
      isRecord(record) && record.revision === selector.value
  );
  const [match] = matches;
  if (!match) {
    throw new Error('No installed Chromium snapshot matches the requested selector.');
  }
  if (matches.length > 1) {
    throw new Error('Multiple installations record this revision. Select an exact catalog version instead.');
  }
  const [versionLabel, rawReceipt] = match;
  const receipt = parseLocatorReceipt(versionLabel, rawReceipt);
  let executablePath: string;
  if (reservedWindowsHistoricalRevision(receipt.revision) || hasWindowsHistoricalMarker(rawReceipt)) {
    if (!await windowsHistoricalPreviewEnabled()) {
      throw new Error('The Windows Chromium 70 preview requires explicit opt-in on a verified native Windows x64 host.');
    }
    assertWindowsHistoricalReceipt(versionLabel, installed);
    const located = await findSelectedSnapshotLaunch({ version: versionLabel, revision: receipt.revision }, installed, home);
    if (relative(join(located.directory, 'chrome.exe'), located.executablePath) !== '') {
      throw new Error('The Windows Chromium 70 preview executable directory is invalid.');
    }
    await verifyWindowsHistoricalExecutable(located.executablePath);
    executablePath = located.executablePath;
  } else {
    ({ executablePath } = await locateSnapshotDirectory(receipt, home));
  }
  return {
    schemaVersion: 1,
    provider: snapshotProvider,
    versionLabel,
    revision: receipt.revision,
    executablePath,
  };
}

/** Resolve a previously selected label without reinterpreting it as an alias. */
export async function findSelectedSnapshotLaunch(
  selected: { version: string; revision: string },
  installed: unknown,
  home: string
): Promise<{ canonicalHome: string; directory: string; executablePath: string }> {
  const mac = isMacOSArm();
  if (!mac && !isWindows()) {
    throw new Error('Managed Chromium snapshots support only macOS Apple Silicon and Windows x64.');
  }
  if (!isRecord(installed) || !Object.hasOwn(installed, selected.version)) {
    throw new Error('The selected Chromium installation is no longer recorded.');
  }
  const receipt = parseLocatorReceipt(selected.version, installed[selected.version]);
  if (receipt.revision !== selected.revision) {
    throw new Error('The selected Chromium installation changed before launch.');
  }
  // The installer writes one direct child per validated label. A configured
  // home alias is allowed, but redirected descendants or a sibling receipt
  // are not launch targets for this selection. which keeps its legacy lookup.
  const canonicalHome = await realpath(home);
  const name = mac ? `${selected.version}.app` : selected.version;
  const root = join(canonicalHome, 'installs');
  const expected = join(root, name);
  if (relative(expected, resolve(receipt.path)) !== '' &&
      relative(resolve(home, 'installs', name), resolve(receipt.path)) !== '') {
    throw new Error('The installed Chromium directory does not match its selected label.');
  }
  await requireDirectSnapshotDirectory(root);
  await requireDirectSnapshotDirectory(expected);
  const located = await locateSnapshotDirectory({ ...receipt, path: expected }, canonicalHome);
  if (relative(expected, located.directory) !== '') {
    throw new Error('The installed Chromium directory does not match its selected label.');
  }
  return { canonicalHome, ...located };
}

async function requireDirectSnapshotDirectory(path: string): Promise<void> {
  const metadata = await lstat(path).catch(() => {
    throw new Error('The installed Chromium directory is missing or unreadable.');
  });
  if (!metadata.isDirectory() || relative(path, await realpath(path)) !== '') {
    throw new Error('The managed Chromium launch directory is redirected or invalid.');
  }
}

async function locateSnapshotDirectory(
  receipt: LocatorReceipt,
  home: string
): Promise<{ directory: string; executablePath: string }> {
  const mac = isMacOSArm();
  if (!mac && !isWindows()) {
    throw new Error('Managed Chromium snapshots support only macOS Apple Silicon and Windows x64.');
  }

  const installsPath = resolve(home, 'installs');
  const installs = await realpath(installsPath).catch(() => {
    throw new Error('The Chromium installs directory is missing or unreadable.');
  });
  const storedPath = resolve(receipt.path);
  if (!isWithin(installsPath, storedPath) && !isWithin(installs, storedPath)) {
    throw new Error('The installed Chromium path is outside the chvm installs directory.');
  }
  const directory = await realpath(storedPath).catch(() => {
    throw new Error('The installed Chromium directory is missing or unreadable.');
  });
  if (!isWithin(installs, directory)) {
    throw new Error('The installed Chromium path is outside the chvm installs directory.');
  }

  const candidates = mac
    ? [join(directory, 'Contents', 'MacOS', 'Chromium')]
    : [join(directory, 'chrome.exe'), join(directory, 'chrome-win', 'chrome.exe')];
  for (const candidate of candidates) {
    try {
      const executablePath = await realpath(candidate);
      if (!isWithin(directory, executablePath) || /[\r\n]/.test(executablePath)) {
        throw new Error('The installed Chromium executable path is unsafe.');
      }
      if (!(await stat(executablePath)).isFile()) {
        throw new Error('The installed Chromium executable path is not a file.');
      }
      await access(executablePath, constants.X_OK);
      return { directory, executablePath };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') continue;
      if (code) throw new Error('The installed Chromium executable is not accessible.');
      throw error;
    }
  }
  throw new Error('The installed Chromium executable is missing.');
}
