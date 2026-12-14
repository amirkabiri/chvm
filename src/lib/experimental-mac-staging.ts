import { execFile } from 'node:child_process';
import { networkInterfaces, tmpdir } from 'node:os';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { verifyExperimentalMacStagePath } from './experimental-mac-stage-path.js';
import { findAppleSiliconTrialPin, type AppleSiliconTrialPin } from './apple-silicon-trial-pin.js';
import { appleSiliconHostPin } from './apple-silicon-host-catalog.js';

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
  return stageReviewedMacArchive(pin, archive, python, await realpath(tmpdir()));
}

const exec = promisify(execFile);

declare const managedPython: unique symbol;
type ManagedPython = string & { readonly [managedPython]: true };

export async function resolveManagedAppleSiliconPython(): Promise<ManagedPython> {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('This preview needs native Apple Silicon Node.');
  }
  const specified = process.env.CHVM_PREVIEW_PYTHON;
  if (specified && !isAbsolute(specified)) throw new Error('Set CHVM_PREVIEW_PYTHON to an absolute Python path.');
  const choices = specified ? [specified] : ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'];
  let python: string | undefined;
  for (const candidate of choices) {
    try {
      const { stdout } = await exec(candidate, ['-I', '-B', '-c', 'import sys; print(int(sys.version_info >= (3, 11)))'], {
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, cwd: '/', shell: false, timeout: 5_000, maxBuffer: 1024,
      });
      if (stdout.trim() === '1') { python = candidate; break; }
    } catch { /* Try the next fixed candidate. */ }
  }
  if (!python) throw new Error('Install Python 3.11+ or set CHVM_PREVIEW_PYTHON to its absolute path.');
  return python as ManagedPython;
}

export async function stageManagedAppleSiliconSnapshot(
  version: string, revision: string, archive: string, ownedWorkspace: string, python: ManagedPython,
): Promise<StagedMacTrial> {
  const pin = appleSiliconHostPin(version, revision);
  if (!pin) throw new Error('No reviewed archive matches the selected Chromium version and revision.');
  return stageReviewedMacArchive(pin, archive, python, ownedWorkspace);
}

async function stageReviewedMacArchive(
  pin: AppleSiliconTrialPin, archive: string, python: string, parentRoot: string,
): Promise<StagedMacTrial> {
  if (!isAbsolute(archive) || !isAbsolute(python) || archive.includes('\0') || python.includes('\0')) {
    throw new Error('Pass absolute paths to the verified ZIP and a trusted Python 3.11+ executable.');
  }
  const args = ['-I', '-B', '-c', __CHVM_EXPERIMENTAL_MAC_STAGER__,
    '--reviewed-pin-from-stdin', '--keep-staged', archive];
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('Cannot determine the staging owner.');
  const parent = await mkdtemp(join(await realpath(parentRoot), 'chvm-mac-trial-'));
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
    throw new Error('Could not stage the pinned ZIP. Check the archive and Python 3.11+. No browser was launched.');
  } finally {
    if (!retained) await rm(parent, { recursive: true, force: true });
  }
}
