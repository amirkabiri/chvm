import { describe, expect, it } from '@jest/globals';
import {
  ChromiumRegistryTooLarge,
  encodeInstalledRegistry,
  MAX_CHROMIUM_REGISTRY_BYTES,
} from '../../src/lib/installed-registry-encoding.js';

describe('ordinary Chromium registry encoding budget', () => {
  it('preserves the existing formatted output for ordinary and opaque legacy records', () => {
    const registry = {
      '138.0.7204.185': { revision: '1465706', path: '/local/example', opaque: ['✓', null] },
      'old-key': { unchanged: { nested: [1, 2] } },
    };
    expect(encodeInstalledRegistry(registry)).toBe(JSON.stringify(registry, null, 2));
  });

  it('can preserve a compact legacy file at exactly the byte limit', () => {
    const overhead = Buffer.byteLength(JSON.stringify({ legacy: '' }), 'utf8');
    const bytes = MAX_CHROMIUM_REGISTRY_BYTES - overhead;
    const legacy = 'é'.repeat(Math.floor(bytes / 2)) + 'x'.repeat(bytes % 2);
    const registry = { legacy };
    const encoded = encodeInstalledRegistry(registry);
    expect(Buffer.byteLength(encoded, 'utf8')).toBe(MAX_CHROMIUM_REGISTRY_BYTES);
    expect(encoded).toBe(JSON.stringify(registry));
    expect(JSON.parse(encoded)).toEqual(registry);
  });

  it('refuses one more UTF-8 byte rather than trimming or altering data', () => {
    const overhead = Buffer.byteLength(JSON.stringify({ legacy: '' }), 'utf8');
    const bytes = MAX_CHROMIUM_REGISTRY_BYTES + 1 - overhead;
    const legacy = 'é'.repeat(Math.floor(bytes / 2)) + 'x'.repeat(bytes % 2);
    const registry = Object.freeze({ legacy });
    expect(() => encodeInstalledRegistry(registry)).toThrow(ChromiumRegistryTooLarge);
    expect(registry.legacy).toBe(legacy);
  });
});
