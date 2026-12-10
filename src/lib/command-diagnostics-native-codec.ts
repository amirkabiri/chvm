import { validRecord, type CommandDiagnostic } from './command-diagnostics-schema.js';

const maxRows = 16;
const maxWireLineBytes = 64;

/** Native helper wire v1: bounded ASCII; never accept raw selectors or paths. */
export function encodeNativeDiagnostic(row: unknown): string | undefined {
  if (!validRecord(row)) return;
  return "1\t" + row.command + "\t" + row.outcome + "\t" + row.elapsedMs + "\n";
}

/** An empty successful response means no rows. Malformed responses are rejected in full. */
export function decodeNativeDiagnostics(bytes: Uint8Array): CommandDiagnostic[] | undefined {
  if (bytes.length > maxRows * maxWireLineBytes) return;
  if (bytes.length === 0) return [];
  if (bytes[bytes.length - 1] !== 10 || bytes.some(byte => byte > 127)) return;
  const lines = Buffer.from(bytes).toString('ascii').split('\n');
  lines.pop();
  if (lines.length > maxRows) return;
  const result: CommandDiagnostic[] = [];
  for (const line of lines) {
    if (line.length + 1 > maxWireLineBytes) return;
    const [version, command, outcome, duration, ...extra] = line.split('\t');
    if (version !== '1' || extra.length !== 0 ||
        duration === undefined || !/^(?:0|[1-9][0-9]{0,5})$/.test(duration)) return;
    const elapsedMs = Number(duration);
    if (String(elapsedMs) !== duration) return;
    const row = { v: 1, command, outcome, elapsedMs };
    if (!validRecord(row)) return;
    result.push(row);
  }
  return result;
}
