import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBuiltCli } from '../helpers/run-built-cli.js';

describe('isolated historical research CLI', () => {
  let scratch: string;
  let research: string;
  let ordinary: string;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'chvm historical CLI '));
    research = join(scratch, 'research empty');
    ordinary = join(scratch, 'ordinary empty');
    mkdirSync(research);
    mkdirSync(ordinary);
  });

  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  it.each(['latest', 'oldest', '76', '76.0.3809.0', '0664998', '1048383'])(
    'does not select %s for the research install', (revision) => {
    const result = runBuiltCli(['research', 'install', revision, '--directory', research, '--local-test-only'], ordinary);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('accepts only exact Chromium revision 664998');
    expect(readdirSync(research)).toEqual([]);
    expect(readdirSync(ordinary)).toEqual([]);
  });

  it('requires explicit local-test acknowledgement before any install action', () => {
    const result = runBuiltCli(['research', 'install', '664998', '--directory', research], ordinary);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--local-test-only');
    expect(readdirSync(research)).toEqual([]);
    expect(readdirSync(ordinary)).toEqual([]);
  });

  it('does not define an interactive launch subcommand', () => {
    const result = runBuiltCli(['research', 'open', '664998', '--directory', research], ordinary);
    expect(result.status).not.toBe(0);
    expect(readdirSync(research)).toEqual([]);
    expect(readdirSync(ordinary)).toEqual([]);
  });

  (process.platform !== 'win32' ? it : it.skip)('fails closed on a non-Windows host', () => {
    const result = runBuiltCli(['research', 'install', '664998', '--directory', research, '--local-test-only'], ordinary);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Windows|x64/i);
    expect(readdirSync(research)).toEqual([]);
    expect(readdirSync(ordinary)).toEqual([]);
  });
});
