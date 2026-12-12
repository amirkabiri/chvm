import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/**
 * Admit only the fresh app staged below this invocation's private directory.
 * This is not an installation receipt or authorization to launch Chromium.
 */
export async function verifyExperimentalMacStagePath(
  ownedParent: string,
  candidate: string,
  uid: number,
): Promise<string> {
  const outer = dirname(dirname(candidate));
  const stagedExecutable = join(candidate, 'Contents', 'MacOS', 'Chromium');
  if (
    dirname(outer) !== ownedParent ||
    !/^chvm-mac-historical-owned-[a-zA-Z0-9_-]{6,32}$/.test(basename(outer)) ||
    candidate !== join(outer, 'chrome-mac', 'Chromium.app')
  ) {
    throw new Error('Staged bundle is outside this invocation.');
  }
  for (const dir of [ownedParent, outer, join(outer, 'chrome-mac'), candidate,
    join(candidate, 'Contents'), join(candidate, 'Contents', 'MacOS')]) {
    const stats = await lstat(dir);
    if (!stats.isDirectory() || stats.uid !== uid || (stats.mode & 0o022) !== 0 ||
        await realpath(dir) !== dir) {
      throw new Error('Redirected, unowned, or shared staging directory.');
    }
  }
  const executable = await lstat(stagedExecutable);
  if (!executable.isFile() || executable.uid !== uid || executable.nlink !== 1 ||
      (executable.mode & 0o7000) !== 0 || (executable.mode & 0o022) !== 0 ||
      (executable.mode & 0o100) === 0 || await realpath(stagedExecutable) !== stagedExecutable) {
    throw new Error('Staged app does not contain a direct managed executable.');
  }
  return candidate;
}
