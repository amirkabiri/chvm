import { describe, expect, it } from '@jest/globals';
import { Buffer } from 'node:buffer';
import { createCrc32c } from '../../src/lib/crc32c.js';

describe('streaming CRC32C', () => {
  it.each([
    ['123456789', '4waSgw=='], // CRC32C check value 0xe3069283.
    ['data', 'rth90Q=='], // Google Cloud Storage Node.js SDK example.
    ['', 'AAAAAA=='],
  ])('encodes the checksum of %j as four big-endian bytes in base64', (input, expected) => {
    const crc32c = createCrc32c();
    crc32c.update(Buffer.from(input));
    expect(crc32c.digestBase64()).toBe(expected);
  });

  it('matches a bitwise reference for all single-byte values', () => {
    for (let byte = 0; byte < 256; byte++) {
      // Bit-at-a-time reference, independent of the production lookup table.
      let expected = (0xffffffff ^ byte) >>> 0;
      for (let bit = 0; bit < 8; bit++) {
        expected = (expected >>> 1) ^ (expected & 1 ? 0x82f63b78 : 0);
      }
      const crc32c = createCrc32c();
      crc32c.update(Uint8Array.of(byte));
      const actual = Buffer.from(crc32c.digestBase64(), 'base64').readUInt32BE();
      expect({ byte, crc: actual }).toEqual({ byte, crc: (expected ^ 0xffffffff) >>> 0 });
    }
  });

  it('uses only the supplied byte ranges and preserves state across empty chunks', () => {
    const bytes = Buffer.from('!123456789?');
    const crc32c = createCrc32c();
    crc32c.update(bytes.subarray(1, 4));
    crc32c.update(new Uint8Array());
    crc32c.update(bytes.subarray(4, 7));
    crc32c.update(bytes.subarray(7, 10));
    expect(crc32c.digestBase64()).toBe('4waSgw==');
  });

  it('keeps instances independent and allows repeated digest reads', () => {
    const standard = createCrc32c();
    const sample = createCrc32c();
    standard.update(Buffer.from('1234'));
    sample.update(Buffer.from('data'));
    const intermediate = standard.digestBase64();
    expect(sample.digestBase64()).toBe('rth90Q==');
    expect(standard.digestBase64()).toBe(intermediate);

    standard.update(Buffer.from('56789'));
    expect(standard.digestBase64()).toBe('4waSgw==');
    expect(sample.digestBase64()).toBe('rth90Q==');
  });
});
