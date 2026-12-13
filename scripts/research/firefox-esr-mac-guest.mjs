// Admission for a future live Firefox lab, not an installed chvm command.
// It NEVER launches Firefox, and a connected host is refused before staging.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const limit = 200 * 1024 * 1024;
const digest = '471e851548b55036461f326f7d44726ae8015d45275843ad53bfd92f1227cee901c19cab3f86ca9c03baf142e83e5db70e17a74c0d0bcc512cbcf1612c481526';
const version = '153.9.0';
const requirement = 'anchor apple generic and identifier = "org.mozilla.firefox" and ' +
  'certificate leaf[subject.OU] = "43AQ936H96"';
const exec = promisify(execFile);

export function requireOfflineGuest(acknowledged, host) {
  if (!acknowledged || host.platform !== 'darwin' || host.arch !== 'arm64' ||
      !Number.isSafeInteger(host.uid) || host.uid <= 0) {
    throw new Error('Use a non-root native Apple Silicon guest and declare --offline-guest.');
  }
  const interfaces = host.interfaces();
  const rows = Object.entries(interfaces).flatMap(([name, entries]) =>
    (entries ?? []).map(address => ({ name, ...address })));
  const v4Loopback = ({ address }) => isIP(address) === 4 && address.startsWith('127.');
  if (!rows.some(row => row.name === 'lo0' && row.internal && v4Loopback(row)) ||
      rows.some(row => row.name !== 'lo0' || !row.internal ||
        !(v4Loopback(row) || row.address === '::1'))) {
    throw new Error('The guest must have only loopback addresses. Remove its network adapter first.');
  }
}

// The operator disconnects the guest externally. These snapshots do not prove
// a VM exists or that someone cannot reconnect it. Check again after staging.
export async function prepareGuestExperiment(input, host, stage) {
  requireOfflineGuest(input.acknowledged, host);
  if (!isAbsolute(input.archive)) throw new Error('Use an absolute path to the staged Mozilla image.');
  const prepared = await stage(input.archive, host.uid);
  try {
    requireOfflineGuest(input.acknowledged, host);
    return { version: prepared.version, signedCopy: true, browserExecuted: false };
  } finally {
    await prepared.dispose();
  }
}

async function system(file, argv) {
  try {
    return (await exec(file, argv, {
      cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
      timeout: 45_000, maxBuffer: 16 * 1024, encoding: 'utf8',
    })).stdout;
  } catch {
    throw new Error('The macOS staging tool refused the exact input: ' + file.split('/').at(-1));
  }
}

async function copyPinnedImage(source, destination, uid) {
  if (await realpath(source) !== source) throw new Error('Use a canonical image path.');
  const input = await open(source, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await input.stat();
    if (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1 || stat.size <= 0 || stat.size > limit) {
      throw new Error('The staged Mozilla image is not an owned regular file within the size limit.');
    }
    const output = await open(destination, 'wx', 0o600);
    try {
      const buf = Buffer.alloc(256 * 1024);
      const hash = createHash('sha512');
      let total = 0;
      for (;;) {
        const { bytesRead } = await input.read(buf, 0, buf.length, null);
        if (bytesRead === 0) break;
        total += bytesRead;
        if (total > stat.size) throw new Error('The staged Mozilla image changed while reading.');
        hash.update(buf.subarray(0, bytesRead));
        for (let at = 0; at < bytesRead;) {
          const { bytesWritten } = await output.write(buf, at, bytesRead - at, null);
          if (bytesWritten === 0) throw new Error('Could not write the staged image.');
          at += bytesWritten;
        }
      }
      if (total !== stat.size || hash.digest('hex') !== digest) {
        throw new Error('The staged image does not match the reviewed signed Mozilla checksum.');
      }
    } finally {
      await output.close();
    }
  } finally {
    await input.close();
  }
}

async function verifyApp(app) {
  if (await realpath(app) !== app || !(await lstat(app)).isDirectory()) {
    throw new Error('The staged Firefox app is not a real directory.');
  }
  const plist = join(app, 'Contents', 'Info.plist');
  const executable = join(app, 'Contents', 'MacOS', 'firefox');
  for (const path of [plist, executable]) {
    if (await realpath(path) !== path || !(await lstat(path)).isFile()) {
      throw new Error('The staged Firefox app has an indirect metadata or binary path.');
    }
  }
  await system('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', app]);
  await system('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R=' + requirement, app]);
  const read = async key => (await system('/usr/libexec/PlistBuddy', ['-c', 'Print ' + key, plist])).trim();
  if (await read('CFBundleIdentifier') !== 'org.mozilla.firefox' ||
      await read('CFBundleShortVersionString') !== version ||
      await read('CFBundleExecutable') !== 'firefox') {
    throw new Error('The staged app is not the exact reviewed Firefox ESR bundle.');
  }
  if (!(await system('/usr/bin/lipo', ['-archs', executable])).trim().split(/\s+/).includes('arm64')) {
    throw new Error('The staged bundle has no native ARM64 slice.');
  }
}

// A private mount can exist even if hdiutil reports an attach error. Hold
// cleanup on any uncertain detach; the caller's catch path must not retry
// that detach and then recursively traverse an unexpectedly mounted tree.
export function createMountCleanup({ readDevice, detachImage, removeRoot }) {
  let pristineDevice;
  let attachAttempted = false;
  let cleanupHeld = false;

  async function detach() {
    if (!attachAttempted || cleanupHeld) {
      throw new Error('The image mount is not eligible for a detach retry.');
    }
    cleanupHeld = true;
    await detachImage();
    if (await readDevice() !== pristineDevice) {
      throw new Error('The image is still mounted.');
    }
    attachAttempted = false;
    cleanupHeld = false;
  }

  return {
    async attach(attachImage) {
      pristineDevice = await readDevice();
      attachAttempted = true;
      await attachImage();
      if (await readDevice() === pristineDevice) {
        throw new Error('No separate read-only image mount found.');
      }
    },
    detach,
    async dispose() {
      if (cleanupHeld) {
        throw new Error('The private image mount could not be safely cleaned up.');
      }
      if (attachAttempted && await readDevice() !== pristineDevice) await detach();
      if (pristineDevice !== undefined && await readDevice() !== pristineDevice) {
        cleanupHeld = true;
        throw new Error('The private image mount could not be safely cleaned up.');
      }
      await removeRoot();
    },
  };
}

async function stagePinnedFirefox(archive, uid) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'chvm-firefox-esr-guest-'));
  const mount = join(root, 'mount');
  const image = join(root, 'firefox.dmg');
  const cleanup = createMountCleanup({
    readDevice: async () => (await lstat(mount)).dev,
    detachImage: () => system('/usr/bin/hdiutil', ['detach', mount]),
    removeRoot: () => rm(root, { recursive: true, force: true }),
  });
  try {
    const info = await lstat(root);
    if (info.uid !== uid || (info.mode & 0o7777) !== 0o700 || await realpath(root) !== root) {
      throw new Error('The staging directory is not private and owned.');
    }
    await copyPinnedImage(archive, image, uid);
    await mkdir(mount, { mode: 0o700 });
    await cleanup.attach(() => system('/usr/bin/hdiutil', [
      'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, image,
    ]));
    const source = join(mount, 'Firefox.app');
    const copy = join(root, 'Firefox.app');
    // Dismount before checking the off-image app; it must not depend on the mount.
    await verifyApp(source);
    await system('/usr/bin/ditto', [source, copy]);
    await cleanup.detach();
    await verifyApp(copy);
    return { version, dispose: cleanup.dispose };
  } catch (error) {
    await cleanup.dispose();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 5 || process.argv[2] !== '--offline-guest' ||
        process.argv[3] !== '--archive') {
      throw new Error('Usage: node scripts/research/firefox-esr-mac-guest.mjs --offline-guest --archive /absolute/path');
    }
    const result = await prepareGuestExperiment(
      { acknowledged: true, archive: process.argv[4] },
      { platform: process.platform, arch: process.arch, uid: process.getuid?.(), interfaces: networkInterfaces },
      stagePinnedFirefox,
    );
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
