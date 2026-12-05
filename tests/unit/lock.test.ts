import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock, isLocked, withLock } from '../../src/lib/lock.js';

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
