import { dirname } from 'node:path';

const listingRow = /^-(?:[r-][w-][x-])(?:[r-]-[x-]){2}\s+\d+\/\d+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+(firefox\/[A-Za-z0-9_.+/-]+)$/;
interface InventoryLimits {
  readonly files: number;
  readonly expandedBytes: number;
}

export function parseMozillaTarListing(listing: string, pin: InventoryLimits): Map<string, number> {
  const rows = listing.endsWith('\n') ? listing.slice(0, -1).split('\n') : listing.split('\n');
  const inventory = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    const hit = listingRow.exec(row);
    const encodedSize = hit?.[1];
    const name = hit?.[2];
    if (encodedSize === undefined || name === undefined) {
      throw new Error('Unexpected file type, mode, or name in the pinned Mozilla archive.');
    }
    const parts = name.split('/');
    const size = Number(encodedSize);
    if (parts.some(item => !item || item === '.' || item === '..') ||
        inventory.has(name) || !Number.isSafeInteger(size) || size < 0 ||
        size > pin.expandedBytes || (total += size) > pin.expandedBytes ||
        inventory.size >= pin.files) {
      throw new Error('Unexpected path, duplicate entry, or size in the pinned Mozilla archive.');
    }
    inventory.set(name, size);
  }
  for (const path of inventory.keys()) {
    for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
      if (inventory.has(parent)) throw new Error('Conflicting file and directory in the pinned Mozilla archive.');
    }
  }
  return inventory;
}
