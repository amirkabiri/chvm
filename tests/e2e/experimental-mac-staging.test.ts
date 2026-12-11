import { describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const cli = resolve('dist/cli.cjs');
function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, 'research', 'stage-mac', ...args], {
    encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, CI: 'true', CHVM_ERROR_REPORTING: '0' },
  });
}
const operands = ['--archive', '/no-archive.zip', '--python', '/never-called/python'];

describe('experimental macOS ZIP staging through the bundled CLI', () => {
  it('exposes an explicit local-only command and does not auto-launch', () => {
    const r = run('--help');
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('--offline-guest');
    expect(r.stdout).toContain('without launching');
  });

  it.each(['50', '92', 'latest', '378086', 'M49', 'M160'])('refuses unpinned selector %s before I/O', value => {
    const r = run(value, ...operands, '--offline-guest');
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('only exact revisions or M-prefixed milestones');
  });

  it.each(['378085', '882387', 'M50', 'M115', 'M159'])('requires offline guest acknowledgement for %s', revision => {
    const r = run(revision, ...operands);
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('disconnected disposable macOS guest');
  });
});
