import assert from 'node:assert/strict';

const mix = 'color-mix(in srgb, #204060 50%, white)';
const literal = '#8090a0'; // Deliberately distinct from the computed mix.
const ids = ['modern', 'fallback', 'literal', 'unstyled'];

export const colorMixStyles = [
  '#modern { background-color: ' + mix + '; }',
  '#fallback { background-color: ' + literal + '; background-color: ' + mix + '; }',
  '#literal { background-color: ' + literal + '; }',
].join('\n');

export const colorMixMarkup = ids.map(id => '<div id="' + id + '">' + id + '</div>').join('\n');

// Executed by the pinned browser, not evaluated by the Node test process.
export const colorMixProbe = [
  'const colors = { supported: CSS.supports("background-color", ' + JSON.stringify(mix) + ') };',
  'for (const id of ' + JSON.stringify(ids) + ') {',
  '  colors[id] = getComputedStyle(document.getElementById(id)).backgroundColor;',
  '}',
].join('\n');

export function validateColorMix(colors, supported) {
  assert.equal(colors?.supported, supported, 'Unexpected CSS.supports(color-mix) result');
  for (const id of ids) assert.ok(typeof colors[id] === 'string' && colors[id], 'Missing swatch: ' + id);
  assert.notEqual(colors.literal, colors.unstyled, 'Literal control must differ from unstyled control');
  if (supported) {
    assert.equal(colors.modern, colors.fallback, 'Modern declaration must win over the fallback');
    assert.notEqual(colors.modern, colors.literal, 'Computed mix must differ from the fallback');
    assert.notEqual(colors.modern, colors.unstyled, 'Computed mix must not be transparent');
  } else {
    assert.equal(colors.modern, colors.unstyled, 'Unsupported declaration must leave the modern swatch unstyled');
    assert.equal(colors.fallback, colors.literal, 'Unsupported declaration must preserve the literal fallback');
  }
}
