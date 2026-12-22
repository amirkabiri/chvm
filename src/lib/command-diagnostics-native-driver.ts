import { spawnSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import type { CommandDiagnostic } from './command-diagnostics-schema.js';
import { decodeNativeDiagnostics, encodeNativeDiagnostic } from './command-diagnostics-native-codec.js';

const writeDeadlineMs = 45;
const readDeadlineMs = 125; // Interactive preview only; not on command exit.
const maxBuffer = 16 * 64;

type Request = { readonly op: 'read-v1' } |
  { readonly op: 'write-v1'; readonly record: CommandDiagnostic };

/**
 * The package adapter supplies its own absolute helper path, never a path
 * from user input or PATH.
 * SIGKILL avoids waiting for a catchable shutdown from a stopped helper.
 */
export function runMacDiagnosticsHelper(
  installedHelper: string, home: string, request: Request,
): CommandDiagnostic[] | undefined {
  if (!isAbsolute(installedHelper) || !isAbsolute(home) || home.includes('\0')) return;
  const input = request.op === 'write-v1' ? encodeNativeDiagnostic(request.record) : '';
  if (input === undefined) return;
  try {
    const p = spawnSync(installedHelper, [request.op, home], {
      cwd: '/',
      env: {},
      input,
      killSignal: 'SIGKILL',
      timeout: request.op === 'write-v1' ? writeDeadlineMs : readDeadlineMs,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      maxBuffer,
    });
    if (p.error || p.signal || p.status !== 0 || !Buffer.isBuffer(p.stdout)) return;
    if (request.op === 'write-v1') return p.stdout.length === 0 ? [] : undefined;
    return decodeNativeDiagnostics(p.stdout);
  } catch {
    return;
  }
}
