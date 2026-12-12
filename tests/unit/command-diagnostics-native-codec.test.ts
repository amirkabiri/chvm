import { describe, expect, it } from '@jest/globals';
import { decodeNativeDiagnostics, encodeNativeDiagnostic } from '../../src/lib/command-diagnostics-native-codec.js';

const opening = { v: 1, command: 'open', outcome: 'launch-dispatched', elapsedMs: 300_000 } as const;
const expected = '1\topen\tlaunch-dispatched\t300000\n';
const decode = (wire: string) => decodeNativeDiagnostics(Buffer.from(wire, 'utf8'));

describe('macOS diagnostics wire boundary', () => {
  it('accepts only canonical complete rows with fixed operation and outcome pairs', () => {
    expect(encodeNativeDiagnostic(opening)).toBe(expected);
    expect(encodeNativeDiagnostic({ ...opening, selector: 'ignored?secret' })).toBeUndefined();
    expect(decode('')).toEqual([]);
    expect(decode(expected)).toEqual([opening]);
    expect(decode(expected.repeat(16))).toHaveLength(16);
    expect(decode(expected.repeat(17))).toBeUndefined();
  });

  it('rejects the full response rather than keeping a valid prefix', () => {
    for (const line of [
      '2\topen\tlaunch-dispatched\t300000\n',
      '1\topen\tok\t0\n',
      '1\tupdate\tlaunch-dispatched\t0\n',
      '1\tinstall\tok\t0000\n',
      '1\tinstall\tok\t1\n',
      '1\tinstall\tok\t300100\n',
      '1\tinstall\tok\t+0\n',
      '1\tinstall\tok\t\u0000\n',
      '1\tinstall\tok\t0\r\n',
      '1\tinstall\tok\t0\tprivate\n',
      '1\tinstall\tok\t۰\n',
      '1\tinstall\tok\t0',
      '\n',
    ]) expect(decode(expected + line)).toBeUndefined();
  });
});
