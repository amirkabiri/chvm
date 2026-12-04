import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cliPath = fileURLToPath(new URL('../../dist/cli.cjs', import.meta.url));

export function runBuiltCli(args: string[], home: string) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    env: { ...process.env, CHVM_HOME: home, NO_COLOR: '1' },
    timeout: 10_000,
  });
  if (result.error) throw result.error;
  return result;
}
