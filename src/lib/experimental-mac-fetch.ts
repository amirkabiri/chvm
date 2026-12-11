import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { findAppleSiliconTrialPin } from './apple-silicon-trial-pin.js';
import { downloadSnapshotArchive } from './downloader.js';

export async function fetchAppleSiliconTrialArchive(
  selector: string,
  directory: string,
  download: typeof downloadSnapshotArchive = downloadSnapshotArchive
): Promise<string> {
  const pin = findAppleSiliconTrialPin(selector);
  if (!pin) throw new Error('Unknown reviewed Apple Silicon trial pin.');
  const uid = process.getuid?.();
  if (
    uid === undefined ||
    !isAbsolute(directory) ||
    /[\u0000-\u001f\u007f]/.test(directory)
  ) {
    throw new Error(
      'Use an absolute private output directory on macOS or Linux.'
    );
  }
  // Canonicalize the common macOS /tmp alias and reject an aliased final
  // directory. The destination is chosen by the caller, who owns it.
  const chosen = resolve(directory);
  const root = await realpath(chosen).catch(() => '');
  const info = root && (await lstat(chosen).catch(() => undefined));
  if (
    !info ||
    !info.isDirectory() ||
    info.uid !== uid ||
    (info.mode & 0o777) !== 0o700
  ) {
    throw new Error(
      'Output directory must already exist, be owned by you, and have mode 0700.'
    );
  }
  const direct = await lstat(root);
  if (
    direct.dev !== info.dev ||
    direct.ino !== info.ino ||
    !direct.isDirectory() ||
    direct.uid !== uid ||
    (direct.mode & 0o777) !== 0o700
  ) {
    throw new Error('Output directory changed before download.');
  }
  // Exclude other-user-writable ancestors except root-owned sticky
  // scratch roots. A canonical path alone does not make a path private.
  for (let path = dirname(root); ; path = dirname(path)) {
    const parent = await lstat(path);
    if (
      !parent.isDirectory() ||
      (parent.uid !== 0 && parent.uid !== uid) ||
      ((parent.mode & 0o022) !== 0 &&
        !(parent.uid === 0 && (parent.mode & 0o1000) !== 0))
    ) {
      throw new Error(
        'Use a private output directory below a trusted local path.'
      );
    }
    if (dirname(path) === path) break;
  }
  const work = await mkdtemp(join(root, `chvm-mac-M${pin.milestone}-`));
  const archive = join(work, `Chromium-${pin.version}-${pin.revision}.zip`);
  let complete = false;
  try {
    await download(pin.archive, archive);
    const file = await open(
      archive,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.uid !== uid ||
        stat.size !== pin.archive.size
      ) {
        throw new Error('Unexpected downloaded archive.');
      }
      const hash = createHash('sha256');
      let bytes = 0;
      for await (const chunk of file.createReadStream({
        autoClose: false,
        end: stat.size - 1,
      })) {
        bytes += chunk.length;
        hash.update(chunk);
      }
      if (bytes !== stat.size || hash.digest('hex') !== pin.sha256) {
        throw new Error('Downloaded archive SHA-256 did not match.');
      }
      await file.chmod(0o600);
    } finally {
      await file.close();
    }
    complete = true;
    return archive;
  } catch {
    throw new Error(
      'Could not fetch and verify the pinned Chromium ZIP. Check network access and retry.'
    );
  } finally {
    if (!complete) await rm(work, { recursive: true, force: true });
  }
}
