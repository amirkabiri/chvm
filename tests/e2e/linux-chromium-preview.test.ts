import { expect, it } from '@jest/globals';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runBuiltCli } from '../helpers/run-built-cli.js';
import { cleanupTestDir, createTestDir } from '../helpers/test-utils.js';

const provider = 'chromium-linux-preview';

it('refuses to launch the Linux Chromium preview with web protections disabled', () => {
  const root = createTestDir();
  try {
    const home = join(root, 'new-home');
    const result = runBuiltCli(['open', '93', '--provider', provider, '--disable-cors'], home);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('requires normal browser protections');
    expect(existsSync(home)).toBe(false);
  } finally {
    cleanupTestDir(root);
  }
});

it('refuses mismatched or unsupported preview selectors before creating any storage', () => {
  const root = createTestDir();
  try {
    const home = join(root, 'new-home');
    for (const selector of ['92', 'latest', '888991', '93.0.4549.3']) {
      const result = runBuiltCli(['install', selector, '--provider', provider], home);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Ubuntu 22\.04 x64|non-root user|93 or exact version 93\.0\.4532\.0/);
      expect(existsSync(home)).toBe(false);
    }
  } finally {
    cleanupTestDir(root);
  }
});
