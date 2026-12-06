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
