import { execFile } from 'node:child_process';
import { networkInterfaces, tmpdir } from 'node:os';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { verifyExperimentalMacStagePath } from './experimental-mac-stage-path.js';
import { findAppleSiliconTrialPin } from './apple-silicon-trial-pin.js';

// Build-time constant; reuses the audited ZIP stager without shipping a second copy.
declare const __CHVM_EXPERIMENTAL_MAC_STAGER__: string;


const stagedMacTrial = Symbol('stagedMacTrial');
export interface StagedMacTrial {
  readonly [stagedMacTrial]: true;
  readonly revision: string;
  readonly parent: string;
  readonly bundle: string;
}

export async function stageExperimentalMacSnapshot(
  selector: string, archive: string, python: string, offlineGuest: boolean,
): Promise<StagedMacTrial> {
  const pin = findAppleSiliconTrialPin(selector);
  if (!pin) {
    throw new Error('This preview accepts only exact revisions or M-prefixed milestones in the reviewed trial catalog.');
  }
  if (!offlineGuest || process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('Use native ARM64 Node in a disconnected disposable macOS guest with --offline-guest.');
  }
  const interfaces = Object.values(networkInterfaces()).flatMap(entries => entries ?? []);
  if (!interfaces.some(entry => entry.internal) || interfaces.some(entry => !entry.internal)) {
    throw new Error('The guest must have loopback only. Remove its virtual network adapter before staging.');
  }
  if (!isAbsolute(archive) || !isAbsolute(python) || archive.includes('\0') || python.includes('\0')) {
    throw new Error('Pass absolute paths to the verified ZIP and a trusted Python 3.11+ executable.');
  }
  const args = ['-I', '-B', '-c', __CHVM_EXPERIMENTAL_MAC_STAGER__,
    '--reviewed-pin-from-stdin', '--keep-staged', archive];
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('Cannot determine the staging owner.');
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'chvm-mac-trial-'));
  let retained = false;
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      let inputError: Error | undefined;
      const child = execFile(python, args, {
        cwd: '/',
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: parent },
        encoding: 'utf8', shell: false, timeout: 180_000, maxBuffer: 8192,
      }, (error, output) => {
        if (error || inputError) reject(error ?? inputError);
        else resolve(output);
      });
      if (!child.stdin) {
        child.kill();
        reject(new Error('Missing archive stager input'));
        return;
      }
      child.stdin.once('error', error => { inputError = error; });
      child.stdin.end(pin.stagingPayload);
    });
    const report: { stagedBundle?: unknown; archive?: unknown; browserExecuted?: unknown } = JSON.parse(stdout);
    const expected = pin.identifier;
    if (typeof report.stagedBundle !== 'string' || !isAbsolute(report.stagedBundle) ||
        !report.stagedBundle.endsWith('/Chromium.app') || /[\u0000-\u001f\u007f]/.test(report.stagedBundle) ||
        report.archive !== expected || report.browserExecuted !== false) throw new Error('Unexpected staging receipt');
    const bundle = await verifyExperimentalMacStagePath(parent, report.stagedBundle, uid);
    retained = true;
    return Object.freeze({ [stagedMacTrial]: true as const, revision: pin.revision, parent, bundle });
  } catch {
    throw new Error('Could not stage the pinned ZIP. Check the archive, Python 3.11+, and the guest setup. No browser was launched.');
  } finally {
    if (!retained) await rm(parent, { recursive: true, force: true });
  }
}
