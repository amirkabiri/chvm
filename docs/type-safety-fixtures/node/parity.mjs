import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import parser from 'jsonc-parser';
const { fixtures } = JSON.parse(readFileSync('../registry-parser-parity.json', 'utf8'));
const label = '108.0.5306.0';
function checked(raw) {
  const stack = [];
  let duplicate = false, malformed = false;
  parser.visit(raw, {
    onObjectBegin() { stack.push(new Set()); },
    onObjectProperty(name) {
      const current = stack.at(-1);
      if (!current) { malformed = true; return; }
      if (current.has(name)) duplicate = true;
      current.add(name);
    },
    onObjectEnd() { stack.pop(); },
    onError() { malformed = true; },
  }, { disallowComments: true, allowTrailingComma: false });
  if (malformed) return { kind: 'invalid-registry', reason: 'malformed-json' };
  if (duplicate) return { kind: 'invalid-registry', reason: 'duplicate-member' };
  const row = JSON.parse(raw)?.[label];
  if (!row || typeof row !== "object" || Array.isArray(row))
    return { kind: "invalid-registry", reason: "missing-record" };
  const badCase = Object.keys(row).some(k => k !== 'revision' && /^[a-z]+$/i.test(k) && k.toLowerCase() === 'revision');
  if (badCase || typeof row.revision !== 'string' || !row.revision)
    return { kind: 'invalid-registry', reason: 'required-field-spelling' };
  return { kind: 'exact', revision: row.revision };
}
for (const f of fixtures) {
  const unchecked = JSON.parse(f.registry)?.[label]?.revision ?? null;
  const result = checked(f.registry);
  console.log(f.id, 'native=', unchecked, 'checked=', JSON.stringify(result));
  assert.deepEqual(result, f.want);
}
