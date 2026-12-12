import { afterEach, describe, expect, it } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { runMacDiagnosticsHelper } from '../../src/lib/command-diagnostics-native-driver.js';

const ready: string[] = [];
afterEach(() => {
  for (const path of ready.splice(0)) rmSync(path, { recursive: true, force: true });
});
function script(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'chvm-driver-fixture-'));
  ready.push(dir);
  const program = join(dir, 'chvm-diagnostics-macos-arm64');
  writeFileSync(program, '#!/bin/sh\n' + source + '\n', { mode: 0o700 });
  return { program, home: join(dir, 'child with spaces') };
}
const record = { v: 1, command: 'open', outcome: 'launch-dispatched', elapsedMs: 200 } as const;
const posix = process.platform === 'darwin' || process.platform === 'linux' ? it : it.skip;
describe('bounded native diagnostics transport', () => {
  posix('uses exact stdin and argv, no shell expansion, no inherited environment', () => {
    const { home, program } = script(
      "test \"$1\" = 'write-v1' || exit 1\n" +
      "case \"$2\" in *'/child with spaces') ;; *) exit 2 ;; esac\n" +
      "test -z \"$CHVM_HOME\" || exit 3\n" +
      "IFS= read -r row || exit 4\n" +
      "test \"$row\" = \"$(printf '1\\topen\\tlaunch-dispatched\\t200')\"",
    );
    expect(runMacDiagnosticsHelper(program, home, { op: 'write-v1', record })).toEqual([]);
  });

  posix('decodes a successful exact response and rejects partial, oversized or unsuccessful output', () => {
    const valid = "printf '1\\topen\\tlaunch-dispatched\\t200\\n'";
    for (const [source, expected] of [
      [valid, [record]],
      [valid + "\nexit 6", undefined],
      [valid + "\nprintf '1\\tinstall\\tok\\t100'", undefined],
      ["i=0; while [ \"$i\" -lt 100 ]; do " + valid + "; i=$((i+1)); done", undefined],
    ] as const) {
      const { home, program } = script(source);
      expect(runMacDiagnosticsHelper(program, home, { op: 'read-v1' })).toEqual(expected);
    }
  });

  posix('bounds a hard-stopped helper and discards bytes written before the timeout', () => {
    const { home, program } = script("printf '1\\topen\\tlaunch-dispatched\\t200\\n'\nkill -STOP \"$$\"");
    const start = performance.now();
    expect(runMacDiagnosticsHelper(program, home, { op: 'read-v1' })).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it('refuses relative paths and normalizes a missing helper to unavailable', () => {
    const { home, program } = script('exit 0');
    expect(runMacDiagnosticsHelper('path-relative', home, { op: 'read-v1' })).toBeUndefined();
    expect(runMacDiagnosticsHelper(program, 'relative', { op: 'read-v1' })).toBeUndefined();
    expect(runMacDiagnosticsHelper(join(program, 'missing'), home, { op: 'read-v1' })).toBeUndefined();
  });
});
