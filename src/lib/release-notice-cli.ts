import { spawn } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { chalkStderr } from 'chalk';
import { isTemporaryPackageRunnerPath } from './package-runner-path.js';
import { getChvmHome } from './storage.js';
import {
  readCachedReleaseNotice,
  eligibleForReleaseNotice,
  isStableReleaseVersion,
  reserveReleaseCheck,
  runReleaseNoticeWorker,
} from './release-notice.js';

const workerFlag = '--__chvm_release_notice_worker_v1';
const ignore = (_command: string) => {};
const forwarded = new Set([
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'node_extra_ca_certs',
  'node_use_system_ca',
  'ssl_cert_file',
  'ssl_cert_dir',
  'systemroot',
  'windir',
]);

function installedEntry(entry: string, version: string): string | undefined {
  if (!isStableReleaseVersion(version) || !process.argv[1]) return;
  try {
    const lexical = resolve(process.argv[1]);
    const actual = realpathSync(lexical);
    const bundled = realpathSync(entry);
    if (
      (process.platform === 'win32'
        ? actual.toLowerCase() !== bundled.toLowerCase()
        : actual !== bundled) ||
      basename(bundled) !== 'cli.cjs' ||
      basename(dirname(bundled)) !== 'dist'
    )
      return;
    const root = dirname(dirname(bundled));
    // A build in a checkout is not an installed chvm CLI.
    if (basename(root) !== 'chvm' || !root.split(sep).includes('node_modules'))
      return;
    // Temporary package-runner copies cannot honor `chvm upgrade`.
    if (isTemporaryPackageRunnerPath(root, lexical)) return;
    const manifestPath = join(root, 'package.json');
    const stat = lstatSync(manifestPath);
    if (!stat.isFile() || stat.size > 64 * 1024) return;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (
      manifest.name === 'chvm' &&
      manifest.version === version &&
      (manifest.bin?.chvm === './dist/cli.cjs' ||
        manifest.bin?.chvm === 'dist/cli.cjs')
    )
      return bundled;
  } catch {
    // Best effort only; never interfere with command dispatch.
  }
  return undefined;
}

function workerEnvironment(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { CHVM_HOME: home };
  for (const [key, value] of Object.entries(process.env)) {
    const lower = key.toLowerCase();
    if (!forwarded.has(lower) || value === undefined) continue;
    // A worker may change directories. Keep the parent’s CA file resolution.
    env[key] =
      lower === 'node_extra_ca_certs' ||
      lower === 'ssl_cert_dir' ||
      lower === 'ssl_cert_file'
        ? value && resolve(value)
        : value;
  }
  return env;
}

/** A return value handles eligible parsed commands; undefined is hidden worker mode. */
export function setupReleaseNotice(
  entry: string,
  version: string
): ((command: string) => void) | undefined {
  const [, , argument, ticket] = process.argv;
  if (argument === workerFlag) {
    if (
      process.argv.length !== 4 ||
      !ticket ||
      !eligibleForReleaseNotice(process.env, true) ||
      !installedEntry(entry, version) ||
      !process.env.CHVM_HOME ||
      !isAbsolute(process.env.CHVM_HOME)
    )
      process.exit(0);

    // Keep a ref'd deadline even if DNS/transport never settles. The worker
    // has no inherited stdio, and never reaches Commander or spawns a child.
    const timer = setTimeout(() => process.exit(0), 5000);
    void runReleaseNoticeWorker({ home: process.env.CHVM_HOME, ticket })
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
        process.exit(0);
      });
    return undefined;
  }

  const interactive = Boolean(
    process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY
  );
  if (!eligibleForReleaseNotice(process.env, interactive)) return ignore;

  function invoke(bare: boolean) {
    try {
      const bundled = installedEntry(entry, version);
      if (!bundled) return;
      const home = resolve(getChvmHome());
      if (bare) {
        // Read before reserving so this invocation cannot show its own result.
        const cached = readCachedReleaseNotice(home, version, Date.now());
        if (cached) {
          const message = `A newer chvm (${cached}) is available. Run chvm upgrade.`;
          const notice = process.env.NO_COLOR ? message : chalkStderr.yellow(message);
          process.stderr.write(`${notice}\n`);
        }
      }
      const reserved = reserveReleaseCheck(home, Date.now());
      if (!reserved) return;
      const child = spawn(process.execPath, [bundled, workerFlag, reserved], {
        cwd: home,
        env: workerEnvironment(home),
        detached: true,
        shell: false,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => {});
      child.unref();
    } catch {
      // Best effort only. Failed spawn still consumes the reserved interval.
    }
  }

  if (process.argv.length === 2) {
    invoke(true);
    return ignore;
  }

  // Read-only commands and explicit upgrade never check here. Keep quiet,
  // help, and machine-readable modes exempt even in an interactive terminal.
  return command => {
    if (
      (command === 'install' || command === 'update') &&
      !process.argv
        .slice(3)
        .some(arg =>
          ['--quiet', '--json', '--help', '-h', '--offline'].includes(arg)
        )
    )
      invoke(false);
  };
}
