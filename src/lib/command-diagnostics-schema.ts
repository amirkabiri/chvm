const commandNames = ['update', 'open', 'install', 'uninstall', 'upgrade'] as const;
const outcomeNames = ['ok', 'launch-dispatched', 'command-failed', 'interrupted'] as const;
const commands: ReadonlySet<string> = new Set(commandNames);
const outcomes: ReadonlySet<string> = new Set(outcomeNames);
export const maxElapsedMs = 300_000;

export interface CommandDiagnostic {
  readonly v: 1;
  readonly command: (typeof commandNames)[number];
  readonly outcome: (typeof outcomeNames)[number];
  readonly elapsedMs: number;
}

export function isDiagnosticCommand(command: string): command is CommandDiagnostic['command'] {
  return commands.has(command);
}

export function commandDiagnostic(
  command: string,
  durationMs: number,
  exitCode: number,
): CommandDiagnostic | undefined {
  if (!isDiagnosticCommand(command) || !Number.isFinite(durationMs)) return;
  const outcome = exitCode === 0 ? (command === 'open' ? 'launch-dispatched' : 'ok') :
    exitCode === 130 || exitCode === 143 ? 'interrupted' : 'command-failed';
  return {
    v: 1,
    command,
    outcome,
    elapsedMs: Math.round(Math.max(0, Math.min(durationMs, maxElapsedMs)) / 100) * 100,
  };
}

export function validRecord(input: unknown): input is CommandDiagnostic {
  if (typeof input !== 'object' || !input || Array.isArray(input)) return false;
  const row = input as Record<string, unknown>;
  return Object.keys(row).length === 4 && row.v === 1 &&
    typeof row.command === 'string' && isDiagnosticCommand(row.command) &&
    typeof row.outcome === 'string' && outcomes.has(row.outcome) &&
    (row.outcome !== 'launch-dispatched' || row.command === 'open') &&
    (row.outcome !== 'ok' || row.command !== 'open') &&
    typeof row.elapsedMs === 'number' && Number.isInteger(row.elapsedMs) &&
    row.elapsedMs >= 0 && row.elapsedMs <= maxElapsedMs && row.elapsedMs % 100 === 0;
}

