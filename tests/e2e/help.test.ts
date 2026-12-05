import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { createTestDir, cleanupTestDir } from '../helpers/test-utils.js';
import { runBuiltCli } from '../helpers/run-built-cli.js';

describe('chvm help (bundled CLI)', () => {
  let home: string;
  beforeEach(() => {
    home = createTestDir();
  });
  afterEach(() => cleanupTestDir(home));

  it.each([[], ['help'], ['--help']].map(args => ({ args })))(
    'shows help for $args',
    ({ args }) => {
      const result = runBuiltCli(args, home);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.stdout).toContain('Usage: chvm');
      for (const command of ['ls', 'update', 'install', 'open', 'uninstall', 'which']) {
        expect(result.stdout).toContain(command);
      }
    }
  );

  it('reports a semantic version', () => {
    const result = runBuiltCli(['--version'], home);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('rejects an unknown command', () => {
    const result = runBuiltCli(['unknown-command'], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unknown command');
  });
});
