import { visit } from 'jsonc-parser';

export class AmbiguousChromiumRegistryError extends Error {
  constructor() {
    super('Ambiguous installed Chromium registry identity. No executable was selected.');
    this.name = 'AmbiguousChromiumRegistryError';
  }
}

// Validate strict JSON with the platform parser. Read the decoded member
// names from the original text, not the parsed object's unique keys.
export function decodeChromiumLocatorRegistry(bytes: string): unknown {
  const registry: unknown = JSON.parse(bytes);
  if (!registry || typeof registry !== 'object' || Array.isArray(registry)) return registry;

  const labels = new Set<string>();
  const identityFieldsByLabel = new Map<string, Set<string>>();
  let malformed = false;
  visit(bytes, {
    onObjectProperty(key, _offset, _length, _line, _column, objectPath) {
      const parent = objectPath();
      if (parent.length === 0) {
        if (labels.has(key)) throw new AmbiguousChromiumRegistryError();
        labels.add(key);
        return;
      }
      if (parent.length !== 1 || typeof parent[0] !== 'string') return;
      const field = key.toLowerCase();
      if (field !== 'revision' && field !== 'path' && field !== 'windowshistoricalpreview') return;
      const canonical = field === 'windowshistoricalpreview' ? 'windowsHistoricalPreview' : field;
      // If a malformed receipt hides a competing revision, even a different
      // seemingly valid selection is ambiguous. Check identity fields across
      // immediate receipts, but not arbitrary additive metadata.
      const seen = identityFieldsByLabel.get(parent[0]) ?? new Set<string>();
      if (canonical !== key || seen.has(field)) throw new AmbiguousChromiumRegistryError();
      seen.add(field);
      identityFieldsByLabel.set(parent[0], seen);
    },
    onError() { malformed = true; },
  }, { disallowComments: true, allowTrailingComma: false });
  if (malformed) throw new SyntaxError('Invalid JSON in the installed Chromium registry.');
  return registry;
}
