import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { acquireLock, isLocked, retriesWithinDelayBudget, withLock } from '../../src/lib/lock.js';

describe('install lock retry delay budget', () => {
  it.each([
    [0, 0],
    [99, 0],
    [100, 1],
    [299, 1],
    [300, 2],
    [699, 2],
    [700, 3],
    [1499, 3],
    [1500, 4],
    [2499, 4],
    [2500, 5],
    [3499, 5],
    [3500, 6],
  ])('schedules only complete retry delays for a %i ms budget (%i delays)', (budget, expected) => {
    expect(retriesWithinDelayBudget(budget)).toBe(expected);
  });

  it('uses the largest complete schedule within the ten-minute budget', () => {
    const budget = 600_000;
    const retries = retriesWithinDelayBudget(budget);
    expect(retries).toBe(602);

    // Model the retry package's delay recurrence independently of the budget helper.
    let scheduledMs = 0;
    let delayMs = 100;
    for (let index = 0; index < retries; index++) {
      scheduledMs += delayMs;
      delayMs = Math.min(delayMs * 2, 1000);
    }
    expect(scheduledMs).toBe(599_500);
    expect(scheduledMs).toBeLessThanOrEqual(budget);
    expect(scheduledMs + delayMs).toBe(600_500);
    expect(scheduledMs + delayMs).toBeGreaterThan(budget);
  });
});

describe('installer filesystem lock in an isolated home', () => {
  let home: string;
  let anchor: string;
  let lockDirectory: string;
  const staleTimeout = 30_000;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'chvm-lock-'));
    anchor = join(home, 'chvm.lock');
    lockDirectory = anchor + '.lock';
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('does not create an anchor or report a lock when checking a clean home', async () => {
    await expect(isLocked(home)).resolves.toBe(false);
    expect(existsSync(anchor)).toBe(false);
    expect(existsSync(lockDirectory)).toBe(false);
  });

  it('passes the larger retry count only for the opt-in scheduled delay budget', async () => {
    const release = async () => {};
    const acquire = jest.spyOn(lockfile, 'lock').mockResolvedValue(release);
    const options = (retries: number) => expect.objectContaining({
      realpath: false,
      retries: expect.objectContaining({ retries, minTimeout: 100, maxTimeout: 1000, factor: 2 }),
      stale: 60_000,
    });
    try {
      await expect(acquireLock(home)).resolves.toBe(release);
      await expect(acquireLock(home, { maxScheduledWaitMs: 600_000 })).resolves.toBe(release);
      expect(acquire).toHaveBeenCalledTimes(2);
      expect(acquire).toHaveBeenNthCalledWith(1, anchor, options(50));
      expect(acquire).toHaveBeenNthCalledWith(2, anchor, options(602));
    } finally {
      acquire.mockRestore();
    }
  });

  it('rejects immediate contention while held and allows reacquisition after release', async () => {
    const release = await acquireLock(home, { timeout: 0 });
    try {
      expect(existsSync(anchor)).toBe(true);
      expect(existsSync(lockDirectory)).toBe(true);
      await expect(isLocked(home)).resolves.toBe(true);
      await expect(acquireLock(home, { timeout: 0 })).rejects.toThrow('Failed to acquire lock');
    } finally {
      await release();
    }

    expect(existsSync(lockDirectory)).toBe(false);
    await expect(isLocked(home)).resolves.toBe(false);
    const reacquired = await acquireLock(home, { timeout: 0 });
    try {
      await expect(isLocked(home)).resolves.toBe(true);
    } finally {
      await reacquired();
    }
  });

  it('ignores the anchor payload and can recover an abandoned lock directory with an old mtime', async () => {
    // proper-lockfile checks the mtime on its sibling directory, not the JSON anchor.
    await writeFile(anchor, JSON.stringify({ pid: process.pid, timestamp: Date.now() }));
    await mkdir(lockDirectory);
    await expect(isLocked(home, { staleTimeout })).resolves.toBe(true);

    const old = new Date('2000-01-01T00:00:00.000Z');
    await utimes(lockDirectory, old, old);
    await expect(isLocked(home, { staleTimeout })).resolves.toBe(false);

    const release = await acquireLock(home, { timeout: 0, staleTimeout });
    try {
      await expect(isLocked(home, { staleTimeout })).resolves.toBe(true);
    } finally {
      await release();
    }
    expect(existsSync(lockDirectory)).toBe(false);
  });

  it('holds the lock throughout the callback, passes through its result, then unlocks', async () => {
    const result = await withLock(home, async () => {
      await expect(isLocked(home)).resolves.toBe(true);
      return { installed: true };
    }, { timeout: 0 });

    expect(result).toEqual({ installed: true });
    await expect(isLocked(home)).resolves.toBe(false);
  });

  it('keeps the operation error when releasing the lock also fails', async () => {
    const failure = new Error('fixture operation failed');
    const release = jest.fn<() => Promise<void>>().mockRejectedValue(new Error('fixture release failed'));
    const acquire = jest.spyOn(lockfile, 'lock').mockResolvedValue(release);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(withLock(home, async () => { throw failure; })).rejects.toBe(failure);
      expect(release).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('Warning: Could not release the chvm lock after the operation failed.');
    } finally {
      warn.mockRestore();
      acquire.mockRestore();
    }
  });

  it('reports a lock release error when the operation succeeds', async () => {
    const failure = new Error('fixture release failed');
    const release = jest.fn<() => Promise<void>>().mockRejectedValue(failure);
    const acquire = jest.spyOn(lockfile, 'lock').mockResolvedValue(release);
    try {
      await expect(withLock(home, async () => 'done')).rejects.toBe(failure);
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      acquire.mockRestore();
    }
  });

  it('propagates the callback error and releases the same lock for subsequent work', async () => {
    const failure = new Error('fixture callback failed');
    await expect(withLock(home, async () => {
      await expect(isLocked(home)).resolves.toBe(true);
      throw failure;
    }, { timeout: 0 })).rejects.toBe(failure);

    await expect(isLocked(home)).resolves.toBe(false);
    const release = await acquireLock(home, { timeout: 0 });
    await release();
  });
});
