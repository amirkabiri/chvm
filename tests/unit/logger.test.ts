import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearLogs,
  createLogger,
  formatLogMessage,
  rotateLogFile,
} from '../../src/lib/logger.js';

const fixedTime = '2026-01-02T03:04:05.006Z';

describe('filesystem logger behavior in an isolated home', () => {
  let home: string;
  let logsDir: string;
  let logFile: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'chvm-logger-'));
    logsDir = join(home, 'logs');
    logFile = join(logsDir, 'chvm.log');
  });

  afterEach(async () => {
    jest.useRealTimers();
    await rm(home, { recursive: true, force: true });
  });

  it('formats the exact timestamp, level and message under a controlled clock', () => {
    jest.useFakeTimers({ now: new Date(fixedTime) });

    expect(formatLogMessage('debug', 'fixture detail')).toBe(
      `${fixedTime} [debug] fixture detail`
    );
  });

  it('writes default info and higher levels synchronously in call order', async () => {
    jest.useFakeTimers({ now: new Date(fixedTime) });
    const logger = createLogger({ chvmHome: home });

    logger.debug('not collected by default');
    logger.info('install began');
    logger.warn('fixture warning');
    logger.error('fixture error');

    expect(await readFile(logFile, 'utf8')).toBe(
      `${fixedTime} [info] install began\n` +
      `${fixedTime} [warn] fixture warning\n` +
      `${fixedTime} [error] fixture error\n`
    );
  });

  it('records debug detail when the debug threshold is explicitly selected', async () => {
    jest.useFakeTimers({ now: new Date(fixedTime) });
    const logger = createLogger({ chvmHome: home, level: 'debug' });

    logger.debug('fixture debug detail');

    expect(await readFile(logFile, 'utf8')).toBe(`${fixedTime} [debug] fixture debug detail\n`);
  });

  it('writes only allowed messages at the error threshold', async () => {
    jest.useFakeTimers({ now: new Date(fixedTime) });
    const logger = createLogger({ chvmHome: home, level: 'error' });

    logger.debug('filtered detail');
    logger.info('filtered status');
    logger.warn('filtered warning');
    logger.error('retained failure');

    expect(await readFile(logFile, 'utf8')).toBe(`${fixedTime} [error] retained failure\n`);
  });

  it('does not rotate an absent file or a file exactly at the size threshold', async () => {
    await mkdir(logsDir);
    await rotateLogFile(logFile, { maxSize: 4 });
    expect(await readdir(logsDir)).toEqual([]);

    await writeFile(logFile, '1234');
    await rotateLogFile(logFile, { maxSize: 4 });
    expect(await readFile(logFile, 'utf8')).toBe('1234');
    expect(await readdir(logsDir)).toEqual(['chvm.log']);
  });

  it('rotates new bytes into .1, shifts the prior backup, and drops the oldest', async () => {
    await mkdir(logsDir);
    await writeFile(logFile, 'current data');
    await writeFile(logFile + '.1', 'previous backup');
    await writeFile(logFile + '.2', 'expired backup');

    await rotateLogFile(logFile, { maxSize: 4, maxFiles: 3 });

    expect(existsSync(logFile)).toBe(false);
    expect((await readdir(logsDir)).sort()).toEqual(['chvm.log.1', 'chvm.log.2']);
    expect(await readFile(logFile + '.1', 'utf8')).toBe('current data');
    expect(await readFile(logFile + '.2', 'utf8')).toBe('previous backup');
  });

  it('clears log files but leaves neighboring state alone', async () => {
    const registry = join(home, 'installed.json');
    await mkdir(logsDir);
    await writeFile(logFile, 'current log');
    await writeFile(logFile + '.1', 'prior log');
    await writeFile(registry, '{}');

    await clearLogs(home);

    expect(await readdir(logsDir)).toEqual([]);
    expect(await readFile(registry, 'utf8')).toBe('{}');
  });

  it('does not create a directory when there are no logs to clear', async () => {
    await expect(clearLogs(home)).resolves.toBeUndefined();
    expect(existsSync(logsDir)).toBe(false);
  });
});
