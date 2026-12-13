import { describe, expect, it } from '@jest/globals';
import {
  assertWindowsHistoricalReceipt, assertWindowsHistoricalReceiptVacant,
  windowsHistoricalMarker, windowsHistoricalRevision, windowsHistoricalRow,
  windowsHistoricalVersion, withWindowsHistoricalPreview,
} from '../../src/lib/windows-historical-preview.js';

describe('exact Windows Chromium 70 catalog and receipt', () => {
  const unrelated = { version: '123.0.0.0', channel: 'Stable', chromium_main_branch_position: 1234567 };
  const marker = { revision: windowsHistoricalRevision, windowsHistoricalPreview: windowsHistoricalMarker };
  it('preserves normal identity and ordering when disabled, and appends exactly one frozen row otherwise', () => {
    const ordinary = [unrelated];
    expect(withWindowsHistoricalPreview(ordinary, false)).toBe(ordinary);
    const preview = withWindowsHistoricalPreview(ordinary, true);
    expect(preview).toEqual([unrelated, windowsHistoricalRow]);
    expect(preview[1]).toBe(windowsHistoricalRow);
    expect(ordinary).toHaveLength(1);
    expect(Object.isFrozen(windowsHistoricalRow)).toBe(true);
  });
  it.each([
    { ...unrelated, version: windowsHistoricalVersion },
    { ...unrelated, chromium_main_branch_position: Number(windowsHistoricalRevision) },
  ])('does not replace a regular version/revision collision: %j', collision => {
    const ordinary = [unrelated, collision];
    expect(withWindowsHistoricalPreview(ordinary, true)).toBe(ordinary);
  });
  it('rejects missing provenance, wrong label and duplicate revision receipts', () => {
    expect(() => assertWindowsHistoricalReceipt(windowsHistoricalVersion, {
      [windowsHistoricalVersion]: { revision: windowsHistoricalRevision },
    })).toThrow('receipt is invalid');
    expect(() => assertWindowsHistoricalReceipt(unrelated.version, { [unrelated.version]: marker }))
      .toThrow('receipt is invalid');
    expect(() => assertWindowsHistoricalReceipt(windowsHistoricalVersion, {
      [windowsHistoricalVersion]: marker,
      [unrelated.version]: { revision: windowsHistoricalRevision },
    })).toThrow('Multiple installed records');
    expect(() => assertWindowsHistoricalReceiptVacant({ [unrelated.version]: marker }))
      .toThrow('conflicting installed record');
    expect(() => assertWindowsHistoricalReceipt(windowsHistoricalVersion, { [windowsHistoricalVersion]: marker }))
      .not.toThrow();
  });
});
