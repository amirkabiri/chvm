import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export type EapFeature = 'apple-silicon-chromium';
const filename: Record<EapFeature, string> = {
  'apple-silicon-chromium': '.eap-apple-silicon-chromium',
};
function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
const refusal = () => new Error('Cannot use Early Access settings in this chvm home. Check its ownership and permissions.');

async function settingsPath(home: string, feature: EapFeature): Promise<string> {
  const path = resolve(home);
  const info = await lstat(path);
  if (!info.isDirectory() || !process.getuid || info.uid !== process.getuid() ||
      (info.mode & 0o022) !== 0) throw refusal();
  const canonical = await realpath(path);
  const check = await lstat(canonical);
  if (check.dev !== info.dev || check.ino !== info.ino) throw refusal();
  return join(canonical, filename[feature]);
}

async function read(path: string): Promise<boolean | undefined> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 ||
          (info.mode & 0o777) !== 0o600 || info.size < 3 || info.size > 4) throw refusal();
      const buffer = Buffer.alloc(5);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const value = buffer.subarray(0, bytesRead).toString('utf8');
      if (value === 'on\n') return true;
      if (value === 'off\n') return false;
      throw refusal();
    } finally {
      await file.close();
    }
  } catch (error) {
    if (missing(error)) return;
    throw error;
  }
}

export async function readEapChoice(home: string, feature: EapFeature): Promise<boolean | undefined> {
  return read(await settingsPath(home, feature));
}

export async function saveEapChoice(home: string, feature: EapFeature, enabled: boolean): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const path = await settingsPath(home, feature);
  // Don't silently replace an unknown or unsafe settings file.
  await read(path);
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.chmod(0o600);
      await file.writeFile(enabled ? 'on\n' : 'off\n');
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
