import { afterEach, describe, expect, it } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const scratch: string[] = [];
const cli = resolve('dist/cli.cjs');
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'chvm-sentry-test-'));
  scratch.push(home);
  const marker = 'credential-that-must-not-leave';
  const eventFile = join(home, 'events');
  const preload = join(home, 'block-and-record.cjs');
  writeFileSync(join(home, 'installed.json'), 'invalid ' + marker);
  writeFileSync(preload, `
    const {EventEmitter}=require('node:events');
    const fs=require('node:fs');
    require('node:https').request = (url, options, done) => {
      if (!String(url).startsWith('https://o4504731452833792.ingest.us.sentry.io/api/4512573981065216/envelope/')) {
        throw new Error('Fixture refuses unexpected network access');
      }
      const req=new EventEmitter();
      req.end=(body)=>{
        fs.appendFileSync(process.env.CHVM_FAKE_SENTRY_LOG, Buffer.from(body).toString()+'\\n');
        const res=new EventEmitter();
        res.statusCode=200;
        res.resume=()=>process.nextTick(()=>res.emit('end'));
        done(res);
      };
      return req;
    };
    if (process.env.CHVM_FAKE_FATAL === '1') process.once('beforeExit', () => {
      throw new Error('credential-that-must-not-leave');
    });
  `);
  const execute = (proxy: boolean, opt: string, fatal: boolean, ...args: string[]) => {
    if (fatal) rmSync(join(home, 'installed.json'));
    return spawnSync(
    process.execPath, ['--require', preload, cli, ...args], {
      env: {
        ...process.env, CHVM_HOME: home, CHVM_ERROR_REPORTING: opt, CHVM_FAKE_SENTRY_LOG: eventFile,
        CHVM_FAKE_FATAL: fatal ? '1' : '0',
        no_proxy: proxy ? '' : 'o4504731452833792.ingest.us.sentry.io',
        NO_PROXY: proxy ? '' : 'o4504731452833792.ingest.us.sentry.io',
        HTTPS_PROXY: proxy ? 'http://127.0.0.1:9' : '',
        https_proxy: proxy ? 'http://127.0.0.1:9' : '',
      },
      encoding: 'utf8', timeout: 5000,
    });
  };
  const run = (opt: string, fatal: boolean, ...args: string[]) => execute(false, opt, fatal, ...args);
  const requireProxy = (...args: string[]) => execute(true, '1', false, ...args);
  return { run, requireProxy, eventFile, marker };
}

describe('built CLI Sentry transport', () => {
  it('preserves local failures and makes no request when disabled', () => {
    const { run, eventFile } = fixture();
    const result = run('0', false, 'which', '1465706');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Error:/);
    expect(existsSync(eventFile)).toBe(false);
  });

  it('does not attempt direct HTTPS when chvm selects a configured proxy', () => {
    const { requireProxy, eventFile } = fixture();
    const result = requireProxy('which', '1465706');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Error:/);
    expect(existsSync(eventFile)).toBe(false);
  });

  it('sends one error envelope without secrets or real paths when enabled', () => {
    const { run, eventFile, marker } = fixture();
    const result = run('1', false, 'which', '1465706');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Error:/);
    const bytes = readFileSync(eventFile, 'utf8');
    const rows = bytes.trim().split('\n');
    expect(rows).toHaveLength(3);
    const envelope = JSON.parse(rows[2]);
    expect(envelope.tags).toEqual({ operation: 'which' });
    expect(envelope.exception.values[0].value).toBe('chvm command failed');
    expect(bytes).not.toContain(marker);
    expect(bytes).not.toContain(resolve('dist/cli.cjs'));
    const releaseId = /^\/\/# debugId=([^\r\n]+)$/m.exec(readFileSync(cli, 'utf8'))?.[1];
    if (releaseId) {
      expect(envelope.debug_meta).toEqual({ images: [{
        type: 'sourcemap', code_file: 'app:///dist/cli.cjs', debug_id: releaseId,
      }] });
    } else {
      expect(envelope.debug_meta).toBeUndefined();
    }
  });

  it('keeps parser errors local and sends the generic category only once', () => {
    const { run, eventFile, marker } = fixture();
    const result = run('1', false, marker);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(marker);
    const bytes = readFileSync(eventFile, 'utf8');
    expect(bytes.trim().split('\n')).toHaveLength(3);
    expect(JSON.parse(bytes.trim().split('\n')[2]).tags).toEqual({ operation: 'arguments' });
    expect(bytes).not.toContain(marker);
  });

  it('captures a usage error in a registered subcommand but not its help', () => {
    const { run, eventFile } = fixture();
    const help = run('1', false, 'which', '--help');
    expect(help.status).toBe(0);
    expect(existsSync(eventFile)).toBe(false);
    const result = run('1', false, 'which');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/missing required argument/);
    const bytes = readFileSync(eventFile, 'utf8');
    expect(bytes.trim().split('\n')).toHaveLength(3);
    expect(JSON.parse(bytes.trim().split('\n')[2]).tags).toEqual({ operation: 'arguments' });
  });

  it('attempts one report for an asynchronous fatal exception without hiding local output', () => {
    const { run, eventFile, marker } = fixture();
    const result = run('1', true, 'ls', '--json');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(marker);
    const bytes = readFileSync(eventFile, 'utf8');
    expect(bytes.trim().split('\n')).toHaveLength(3);
    expect(JSON.parse(bytes.trim().split('\n')[2]).tags).toEqual({ operation: 'fatal' });
    expect(bytes).not.toContain(marker);
  });

  it('leaves explicit feedback off when stdin is not interactive', () => {
    const { run, eventFile } = fixture();
    const result = run('0', false, 'feedback');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Nothing was sent.');
    expect(existsSync(eventFile)).toBe(false);
  });
});
