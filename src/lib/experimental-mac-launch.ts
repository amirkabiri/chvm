import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { findAppleSiliconTrialPin } from './apple-silicon-trial-pin.js';
import type { StagedMacTrial } from './experimental-mac-staging.js';
import { verifyExperimentalMacStagePath } from './experimental-mac-stage-path.js';

const exec = promisify(execFile);
const systemEnvironment = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
type NetworkAddress = { internal: boolean; address: string };
type Dispatch = (executable: '/usr/bin/open', args: string[]) => Promise<unknown>;

function checkTrialNetwork(addresses: NetworkAddress[]): void {
  if (addresses.length === 0 || addresses.some(({ internal, address }) =>
    !internal || (address !== '::1' && !(isIP(address) === 4 && address.startsWith('127.')))
  )) {
    throw new Error('Remove the virtual network adapter from the disposable macOS guest.');
  }
}

export async function dispatchOwnedMacTrial(
  stage: { parent: string; bundle: string },
  revision: string,
  uid: number,
  trial: {
    offlineGuest: boolean;
    nativeAppleSilicon: boolean;
    addresses: () => NetworkAddress[];
    canRunTranslated: () => Promise<boolean>;
    dispatch: Dispatch;
  },
): Promise<{ result: 'dispatch-only'; profile: string }> {
  if (!trial.offlineGuest || !trial.nativeAppleSilicon) {
    throw new Error('Use native ARM64 Node inside a disconnected disposable macOS guest.');
  }
  const pin = findAppleSiliconTrialPin(revision);
  if (!pin || pin.revision !== revision) {
    throw new Error('The launch proof has no pin for this exact revision.');
  }
  checkTrialNetwork(trial.addresses());
  if (pin.architecture === 'x86_64' && !(await trial.canRunTranslated())) {
    throw new Error('Rosetta did not pass an Intel execution check.');
  }
  const bundle = await verifyExperimentalMacStagePath(stage.parent, stage.bundle, uid);
  const profile = await mkdtemp(join(dirname(dirname(bundle)), 'trial-profile-'));
  // A single snapshot cannot prove persistent isolation. This is only a
  // second refusal gate after the user's external disconnected-guest setup.
  checkTrialNetwork(trial.addresses());
  await trial.dispatch('/usr/bin/open', [
    '-n', '-a', bundle, '--args', `--user-data-dir=${profile}`, 'about:blank',
  ]);
  return { result: 'dispatch-only', profile };
}

/** Internal candidate only. A non-throwing result does not prove browser startup or render. */
export async function openStagedMacTrial(
  stage: StagedMacTrial,
  offlineGuest: boolean,
): Promise<{ result: 'dispatch-only'; profile: string }> {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('Cannot determine the staging owner.');
  return dispatchOwnedMacTrial(stage, stage.revision, uid, {
    offlineGuest,
    nativeAppleSilicon: process.platform === 'darwin' && process.arch === 'arm64',
    addresses: () => Object.values(networkInterfaces()).flatMap(entries => entries ?? []),
    canRunTranslated: canRunIntelMacPreview,
    async dispatch(executable, args) {
      try {
        await exec(executable, args, {
          env: systemEnvironment, cwd: '/', shell: false, timeout: 10_000, maxBuffer: 4096,
        });
      } catch {
        throw new Error('macOS did not confirm launch dispatch. Browser startup is unknown.');
      }
    },
  });
}

export async function canRunIntelMacPreview(): Promise<boolean> {
  try {
    const { stdout } = await exec('/usr/bin/arch', ['-x86_64', '/usr/sbin/sysctl', '-in', 'sysctl.proc_translated'], {
      env: systemEnvironment, cwd: '/', shell: false, timeout: 5_000, maxBuffer: 1024,
    });
    return stdout.trim() === '1';
  } catch {
    return false;
  }
}
