import { discoverSystemBrowsers } from '../../src/lib/system-browser-discovery.js';

const expectedHost = process.argv[2];
const result = await discoverSystemBrowsers();
const actualHost = result.target.platform + '/' + result.target.arch;
if (expectedHost !== actualHost) {
  console.error('Unexpected runner target: ' + actualHost);
  process.exitCode = 1;
}
const expected = actualHost === 'win32/x64' ? 'edge-system' :
  actualHost === 'darwin/arm64' ? 'safari-system' : undefined;
const observation = result.observations.find(item => item.provider === expected);
if (observation?.state !== 'found') process.exitCode = 1;

// CI output deliberately excludes paths. This proves discovery, not runtime support.
const observations = result.observations.map(item => {
  if (item.state !== 'found') return item;
  const { path: _path, ...rest } = item;
  return rest;
});
console.log(JSON.stringify({ evidenceKind: 'read-only-discovery', ...result, observations }, null, 2));
