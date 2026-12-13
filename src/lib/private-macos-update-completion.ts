import { spawn, type ChildProcess } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { release } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import packageJson from '../../package.json';
import { commandDiagnostic } from './command-diagnostics.js';
import { getChvmHome } from './storage.js';

type UpdateCompletion =
  | { readonly kind: 'success'; readonly chvmHome: string }
  | { readonly kind: 'failure' };
type FinalizeUpdate = (result: UpdateCompletion) => Promise<void>;
const deadlineMs = 45;

// The owned, sealed helper does not fork. Keep the child referenced until its
// close event (after exit and pipe closure). Never race the deadline and return
// without joining. This cannot bound an uninterruptible kernel wait.
function writeJoined(helper: string, home: string, row: string): Promise<void> {
  return new Promise(resolveDone => {
    // Respect any existing signal handler; skip optional history in that case.
    if (process.listenerCount('SIGINT') || process.listenerCount('SIGTERM')) {
      resolveDone();
      return;
    }
    let child: ChildProcess | undefined;
    let interrupted: 'SIGINT' | 'SIGTERM' | undefined;
    const stop = () => { try { child?.kill('SIGKILL'); } catch { /* already gone */ } };
    const onInt = () => { interrupted ??= 'SIGINT'; stop(); };
    const onTerm = () => { interrupted ??= 'SIGTERM'; stop(); };
    const removeListeners = () => {
      process.off('SIGINT', onInt);
      process.off('SIGTERM', onTerm);
    };

    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
    const timer = setTimeout(stop, deadlineMs);
    try {
      child = spawn(helper, ['write-v1', home], {
        cwd: '/', env: {}, detached: false, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch {
      clearTimeout(timer);
      removeListeners();
      resolveDone();
      return;
    }
    child.once('close', () => {
      clearTimeout(timer);
      removeListeners();
      if (interrupted) {
        // Restore the original signal result only once the helper is reaped.
        // Do not resolve the action promise into its normal explicit exit.
        process.kill(process.pid, interrupted);
        return;
      }
      resolveDone();
    });
    child.on('error', stop);
    child.stdin?.on('error', stop);
    child.stdout?.on('error', stop);
    child.stdout?.on('data', stop); // A successful write never emits any data.
    child.stdin?.end(row);
  });
}

// One command, one local best-effort completion. Rehearsal is inaccessible in
// ordinary builds, including with the environment flag or an adjacent helper.
export function beginPrivateUpdateCompletion(): FinalizeUpdate | undefined {
  if (!('private' in packageJson) || packageJson.private !== true ||
      process.env.CHVM_PRIVATE_MAC_DIAGNOSTICS_REHEARSAL !== '1' ||
      process.platform !== 'darwin' || process.arch !== 'arm64' ||
      !/^(?:25|27)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(release())) return;
  const helper = join(__dirname, 'chvm-diagnostics-macos-arm64');
  try {
    const st = lstatSync(helper, { throwIfNoEntry: false });
    if (!st?.isFile() || (st.mode & 0o111) === 0 || (st.mode & 0o6022) !== 0) return;
    const start = performance.now();
    let used = false;
    return async result => {
      if (used) return;
      used = true;
      try {
        const exitCode = result.kind === 'success' ? 0 : 1;
        const record = commandDiagnostic('update', performance.now() - start, exitCode);
        if (!record || (record.outcome !== 'ok' && record.outcome !== 'command-failed')) return;
        const home = resolve(result.kind === 'success' ? result.chvmHome : getChvmHome());
        await writeJoined(helper, home, `1\tupdate\t${record.outcome}\t${record.elapsedMs}\n`);
      } catch {
        // No optional diagnostics failure may replace the command result.
      }
    };
  } catch {
    return;
  }
}
