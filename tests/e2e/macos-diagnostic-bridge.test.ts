import { afterEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const scratch: string[] = [];
afterEach(() => { for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true }); });
const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64' ? it : it.skip;

const qualified = /^(?:25|27)\./.test(release()) ? appleSilicon : it.skip;

function fixtures(kernelOverride?: string) {
  const root = mkdtempSync(join(tmpdir(), 'chvm-native-bridge-e2e-'));
  scratch.push(root);
  const home = join(root, 'home with spaces');
  mkdirSync(home, { mode: 0o700 });
  const cli = join(root, 'cli.cjs');
  copyFileSync(resolve('dist/cli.cjs'), cli);
  const preload = join(root, 'offline.cjs');
  const noNetwork = "globalThis.fetch = require('node:https').request = () => {throw new Error('unexpected network');};";
  writeFileSync(preload, noNetwork + (kernelOverride === undefined ? '' :
    "require('node:os').release = () => " + JSON.stringify(kernelOverride) + ";"));
  const helper = join(root, 'chvm-diagnostics-macos-arm64');
  function script(lines: string) {
    writeFileSync(helper, '#!/bin/sh\n' + lines + '\n', { mode: 0o755 });
  }
  function run(...args: string[]) {
    const out = spawnSync(process.execPath, ['--require', preload, cli, ...args], {
      env: { ...process.env, CHVM_HOME: home, CHVM_ERROR_REPORTING: '0', NO_COLOR: '1' },
      encoding: 'utf8', timeout: 4000,
    });
    expect(out.error).toBeUndefined();
    return { status: out.status, stdout: out.stdout, stderr: out.stderr };
  }
  return { home, run, script, helper };
}

describe('macOS diagnostics beside the real CLI bundle', () => {
  appleSilicon.each(['24.6.0', '26.0.0', '28.0.0', '25', '27.0.0-unknown'])(
    'preserves command output without invoking the helper on Darwin %s', (kernel) => {
      const { home, run, script } = fixtures(kernel);
      const before = run('open', 'not-installed');
      expect(before.status).toBe(1);
      script("printf 'invoked' > \"$2/attempted\"");
      expect(run('open', 'not-installed')).toEqual(before);
      expect(existsSync(join(home, 'attempted'))).toBe(false);
    });

  qualified('keeps failed command output and status when a helper stalls', () => {
    const { home, run, script } = fixtures();
    const selector = 'private-browser-selector';
    const before = run('open', selector);
    expect(before.status).toBe(1);
    script("test \"$1\" = 'write-v1' || exit 1\nIFS= read -r row || exit 2\n" +
      "printf '%s\\n' \"$row\" > \"$2/observed\"\nkill -STOP \"$$\"");
    expect(run('open', selector)).toEqual(before);
    const sent = readFileSync(join(home, 'observed'), 'utf8');
    expect(sent).toMatch(/^1\topen\tcommand-failed\t[0-9]+\n$/);
    expect(sent).not.toContain(selector);
    expect(sent).not.toContain(home);
  });

  qualified('does not invoke a helper for read-only commands or via a symbolic link', () => {
    const { home, run, script, helper } = fixtures();
    const attempted = join(home, 'attempted');
    script("printf 'invoked' > \"$2/attempted\"");
    expect(run('ls', '--json').status).toBe(0);
    expect(run('--version').status).toBe(0);
    expect(existsSync(attempted)).toBe(false);
    const moved = helper + '.other';
    copyFileSync(helper, moved);
    rmSync(helper);
    symlinkSync(moved, helper);
    expect(run('open', 'not-installed').status).toBe(1);
    expect(existsSync(attempted)).toBe(false);
  });
});
