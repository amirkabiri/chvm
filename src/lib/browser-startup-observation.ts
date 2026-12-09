import type { ChildProcess } from 'node:child_process';

type StartupExit = 'nonzero-exit' | 'fatal-signal';
const crashSignals = new Set(['SIGABRT', 'SIGBUS', 'SIGFPE', 'SIGILL', 'SIGSEGV', 'SIGTRAP']);

/**
 * Only used for a detached browser child that chvm itself spawned. A successful
 * system launcher or existing-profile handoff does not identify a browser PID.
 */
export function observeEarlyBrowserExit(child: ChildProcess, milliseconds = 600): Promise<StartupExit | undefined> {
  return new Promise(resolve => {
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      if (signal && crashSignals.has(signal)) resolve('fatal-signal');
      else if (!signal && code !== null && code !== 0) resolve('nonzero-exit');
      else resolve(undefined);
    };
    const handler = () => {
      child.removeListener('exit', onExit);
      resolve(undefined);
    };
    const timer = setTimeout(handler, milliseconds);
    child.once('exit', onExit);
  });
}
