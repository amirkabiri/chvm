import { Buffer } from 'node:buffer';

// Reflected Castagnoli polynomial (CRC32C), not the IEEE CRC used by ZIP.
const polynomial = 0x82f63b78;
const table = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ ((value & 1) ? polynomial : 0);
  }
  return value;
});

export function createCrc32c(): {
  update(bytes: Uint8Array): void;
  digestBase64(): string;
} {
  let state = 0xffffffff;
  return {
    update(bytes) {
      let current = state;
      for (let index = 0; index < bytes.length; index++) {
        // The loop bounds the byte index; the mask bounds the 256-entry table.
        current = (current >>> 8) ^ table[(current ^ bytes[index]!) & 0xff]!;
      }
      state = current;
    },
    digestBase64() {
      // Cloud Storage represents CRC32C as four big-endian bytes in base64.
      const digest = Buffer.alloc(4);
      digest.writeUInt32BE((state ^ 0xffffffff) >>> 0);
      return digest.toString('base64');
    },
  };
}
