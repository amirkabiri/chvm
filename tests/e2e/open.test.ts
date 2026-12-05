import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

describe('chvm open (bundled CLI, offline)', () => {
  let home: string;

  beforeEach(() => {
    home = createTestDir();
    writeFileSync(
      join(home, 'available.json'),
      JSON.stringify([
        { version: '92.0.4515.159', chromium_main_branch_position: null, channel: 'Stable' },
      ])
    );
  });
  afterEach(() => cleanupTestDir(home));

  it('reports the missing snapshot once without recording an installation', () => {
    const result = runBuiltCli(['open', '92'], home);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('No Chromium snapshot revision is available for 92.0.4515.159.');
    expect(result.stderr.match(/Error:/g)).toHaveLength(1);
    expect(existsSync(join(home, 'installed.json'))).toBe(false);
  });
});
