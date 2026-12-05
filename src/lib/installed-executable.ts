import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isMacOSArm, isWindows } from './platform-check.js';

export const snapshotProvider = 'chromium-snapshot' as const;
const fullVersion = /^\d+\.\d+\.\d+\.\d+$/;
const revisionNumber = /^[1-9]\d*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
  if (!revisionNumber.test(query) && !fullVersion.test(query)) {
    throw new Error('Provide an exact installed Chromium revision or full four-part catalog version.');
  }
  if (!isRecord(installed)) {
    throw new Error('Invalid installed Chromium registry.');
  }

  // Resolve from the stored installation, never from the mutable catalog.
  const matches = Object.entries(installed).filter(([label, record]) =>
    fullVersion.test(query) ? label === query :
      isRecord(record) && record.revision === query
  );
  if (matches.length === 0) {
    throw new Error('No installed Chromium snapshot matches the requested selector.');
  }
  if (matches.length > 1) {
    throw new Error('Multiple installations record this revision. Select an exact catalog version instead.');
  }
  const [[versionLabel, record]] = matches;
  if (!isRecord(record) || typeof record.revision !== 'string' ||
    !revisionNumber.test(record.revision) || typeof record.path !== 'string' ||
    !record.path || !fullVersion.test(versionLabel) && versionLabel !== record.revision) {
    throw new Error('The installed Chromium record is invalid.');
  }

  const installsPath = resolve(home, 'installs');
  const installs = await realpath(installsPath).catch(() => {
    throw new Error('The Chromium installs directory is missing or unreadable.');
  });
  const storedPath = resolve(record.path);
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
      return {
        schemaVersion: 1,
        provider: snapshotProvider,
        versionLabel,
        revision: record.revision,
        executablePath,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') continue;
      if (code) throw new Error('The installed Chromium executable is not accessible.');
      throw error;
    }
  }
  throw new Error('The installed Chromium executable is missing.');
}
