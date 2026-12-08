import type { CachedChromiumVersion } from './storage.js';

export function resolveVersion<T extends CachedChromiumVersion>(
  query: string,
  available: readonly T[]
): T | null {
  if (!available || available.length === 0) {
    return null;
  }

  // Handle special keywords
  if (query === 'latest') {
    return available[0] ?? null;
  }

  if (query === 'oldest') {
    // Return last item
    return available[available.length - 1] ?? null;
  }

  // Try exact version match
  let match = available.find(item => item.version === query);
  if (match) return match;

  // Only a complete decimal query can name an exact branch position.
  if (/^[1-9]\d*$/.test(query)) {
    match = available.find(
      item => item.chromium_main_branch_position?.toString() === query
    );
    if (match) return match;
  }

  // A partial version must end at a component boundary: "9" is not "92".
  if (!/^\d+(?:\.\d+){0,2}$/.test(query)) return null;
  return available.find(item => item.version?.startsWith(query + '.')) ?? null;
}
