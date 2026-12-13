import { describe, expect, it } from '@jest/globals';
import {
  AmbiguousChromiumRegistryError,
  decodeChromiumLocatorRegistry,
} from '../../src/lib/chromium-locator-registry.js';

describe('Chromium locator registry decoder', () => {
  it.each([
    '{"108.0.5306.0":{},"108.0.5306.0":{}}',
    String.raw`{"108.0.5306.\u0030":{},"108.0.5306.0":{}}`,
    '{"108.0.5306.0":{"revision":"1","revision":"2"}}',
    String.raw`{"108.0.5306.0":{"revision":"1","rev\u0069sion":"2"}}`,
    '{"108.0.5306.0":{"path":"one","path":"two"}}',
    '{"108.0.5306.0":{"Revision":"1","revision":"2"}}',
    '{"108.0.5306.0":{"Path":"only"}}',
    '{"70.0.3538.0":{"windowsHistoricalPreview":"win-x64-587811","windowsHistoricalPreview":null}}',
    '{"70.0.3538.0":{"WindowsHistoricalPreview":"win-x64-587811"}}',
  ])('rejects multiple or case-aliased identities in %s', (raw) => {
    expect(() => decodeChromiumLocatorRegistry(raw)).toThrow(AmbiguousChromiumRegistryError);
  });

  it.each(['{', '{"108.0.5306.0":{},}', '{/* comment */}'])('rejects non-JSON syntax in %s', (raw) => {
    expect(() => decodeChromiumLocatorRegistry(raw)).toThrow(SyntaxError);
  });

  it('preserves permissive shape checking, legacy labels and unrelated metadata', () => {
    expect(decodeChromiumLocatorRegistry('null')).toBeNull();
    expect(decodeChromiumLocatorRegistry('[]')).toEqual([]);
    expect(decodeChromiumLocatorRegistry(
      '{"1465706":{"revision":"1465706","path":"files","future":{"Path":1,"Path":2}},"junk":null}'
    )).toEqual({ '1465706': { revision: '1465706', path: 'files', future: { Path: 2 } }, junk: null });
  });
});
