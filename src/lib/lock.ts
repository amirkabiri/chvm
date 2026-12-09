/**
 * Lock module - File locking for concurrent operations
 */

import lockfile from 'proper-lockfile';
import { join } from 'path';
import { existsSync } from 'fs';
import fs from 'fs/promises';

const retryMinDelayMs = 100;
const retryMaxDelayMs = 1000;
const retryFactor = 2;

export interface LockOptions {
  timeout?: number;
  maxScheduledWaitMs?: number;
  staleTimeout?: number;
}

export type ReleaseLock = () => Promise<void>;

// Bound scheduled retry delays, not filesystem time or a wall-clock deadline.
export function retriesWithinDelayBudget(budgetMs: number): number {
  if (!Number.isFinite(budgetMs)) return 0;

  let remaining = Math.floor(budgetMs);
  let delay = retryMinDelayMs;
  let retries = 0;
  while (delay < retryMaxDelayMs && remaining >= delay) {
    remaining -= delay;
    delay = Math.min(delay * retryFactor, retryMaxDelayMs);
    retries++;
  }
  // Once backoff reaches the cap, all later delays are identical.
  return retries + (delay === retryMaxDelayMs ? Math.floor(remaining / retryMaxDelayMs) : 0);
}

export async function acquireLock(
  chvmHome: string,
  options: LockOptions = {}
): Promise<ReleaseLock> {
  const { timeout = 5000, staleTimeout = 60000, maxScheduledWaitMs } = options;
  const lockFile = join(chvmHome, 'chvm.lock');

  // Ensure lock file exists
  if (!existsSync(lockFile)) {
    await fs.writeFile(
      lockFile,
      JSON.stringify({
        pid: process.pid,
        timestamp: Date.now(),
      }),
      'utf8'
    );
  }

  try {
    const release = await lockfile.lock(lockFile, {
      retries: {
        retries: maxScheduledWaitMs === undefined
          ? Math.floor(timeout / retryMinDelayMs)
          : retriesWithinDelayBudget(maxScheduledWaitMs),
        minTimeout: retryMinDelayMs,
        maxTimeout: retryMaxDelayMs,
        factor: retryFactor,
      },
      stale: staleTimeout,
      realpath: false,
    });

    return release;
  } catch (error) {
    throw new Error(`Failed to acquire lock: ${(error as Error).message}`);
  }
}

export async function releaseLock(release: ReleaseLock): Promise<void> {
  if (typeof release === 'function') {
    await release();
  }
}

export async function withLock<T>(
  chvmHome: string,
  fn: () => Promise<T>,
  options: LockOptions = {}
): Promise<T> {
  const release = await acquireLock(chvmHome, options);

  let operationFailed = false;
  try {
    return await fn();
  } catch (error) {
    operationFailed = true;
    throw error;
  } finally {
    try {
      await releaseLock(release);
    } catch (error) {
      if (!operationFailed) throw error;
      // Preserve the command failure and report cleanup trouble separately.
      console.warn('Warning: Could not release the chvm lock after the operation failed.');
    }
  }
}

export async function isLocked(
  chvmHome: string,
  options: { staleTimeout?: number } = {}
): Promise<boolean> {
  const { staleTimeout = 60000 } = options;
  const lockFile = join(chvmHome, 'chvm.lock');

  if (!existsSync(lockFile)) {
    return false;
  }

  try {
    const locked = await lockfile.check(lockFile, {
      stale: staleTimeout,
      realpath: false,
    });

    return locked;
  } catch (error) {
    return false;
  }
}
