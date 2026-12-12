import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, realpath, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { findFirefoxMozilla } from './firefox-mozilla.js';
import { verifyFirefoxLaunchTree } from './firefox-launch-tree.js';
import reviewed from '../../tests/fixtures/firefox-launch/153.9.0esr-linux64.json';

const launchable = '153.9.0esr';
const displayVariables = [
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
  'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE',
] as const;

export async function openFirefoxMozilla(
  version: string, home: string, disableCors: boolean | undefined,
): Promise<void> {
  if (disableCors) throw new Error('--disable-cors is only available for Chromium.');
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('Managed Firefox launch only supports Linux x64.');
  }
  const uid = process.getuid?.();
  if (uid === undefined || uid === 0) throw new Error('Open managed Firefox as a non-root user.');
  if (version !== launchable) throw new Error('Managed Firefox launch requires exact version ' + launchable + '.');

  const located = await findFirefoxMozilla(version, home);
  const root = dirname(located.executablePath);
  try {
    await verifyFirefoxLaunchTree(root, reviewed.files);
  } catch {
    throw new Error('The installed Firefox files do not match the reviewed archive. Install the same exact version in a new private CHVM_HOME.');
  }

  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error('Managed Firefox launch requires a graphical Linux session.');
  }
  const profiles = join(dirname(dirname(root)), 'launch-profiles');
  await mkdir(profiles, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const info = await lstat(profiles);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700 ||
      await realpath(profiles) !== profiles) {
    throw new Error('The managed Firefox profile store must be a private, owned directory.');
  }
  const profile = await mkdtemp(join(profiles, 'profile-'));
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
  for (const key of displayVariables) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  try {
    await new Promise<void>((complete, fail) => {
      const child = spawn(located.executablePath, ['--profile', profile, 'about:blank'], {
        cwd: root, shell: false, detached: true, stdio: 'ignore', env,
      });
      child.once('error', () => fail(new Error('Firefox startup could not be dispatched.')));
      child.once('spawn', () => {
        child.unref();
        complete();
      });
    });
  } catch (error) {
    await rmdir(profile).catch(() => { /* Only remove the unused empty directory. */ });
    throw error;
  }
  console.log('Firefox ' + version + ' launch dispatched.');
}
