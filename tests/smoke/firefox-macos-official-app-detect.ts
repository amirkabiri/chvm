import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { discoverSystemBrowsers, type BrowserDiscoveryIO } from '../../src/lib/system-browser-discovery.js';

// This adapter exists only in the lab. The production CLI still examines
// its fixed /Applications candidate and has no input to pick another path.
const fixed = '/Applications/Firefox.app';
assert.equal(process.platform + '/' + process.arch, 'darwin/arm64');
assert.equal(process.argv.length, 3);
const root = await realpath(process.argv[2]);
const app = join(root, 'Firefox.app');
const allowed = new Map([
  [fixed, app],
  [fixed + '/Contents/Info.plist', join(app, 'Contents', 'Info.plist')],
  [fixed + '/Contents/MacOS/firefox', join(app, 'Contents', 'MacOS', 'firefox')],
]);
const run = promisify(execFile);

const io: BrowserDiscoveryIO = {
  async realpath(path) {
    const target = allowed.get(path);
    // Hide all other candidate inventory from this source-only control.
    if (!target) throw Object.assign(new Error('Other fixed paths not mapped'), { code: 'ENOENT' });
    assert.equal(await realpath(target), target);
    return path;
  },
  async read(path, position, count, direct) {
    const target = allowed.get(path);
    assert.ok(target && direct && count > 0 && count <= 65_537);
    const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      assert.ok((await file.stat()).isFile());
      const buffer = Buffer.alloc(count);
      const { bytesRead } = await file.read(buffer, 0, count, position);
      return buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  },
  async run(executable, argv, env, input) {
    assert.ok(executable === '/usr/bin/plutil' || executable === '/usr/bin/codesign');
    const args = [...argv];
    if (executable === '/usr/bin/codesign') {
      assert.equal(args.at(-1), fixed);
      args[args.length - 1] = app;
    }
    const pending = run(executable, args, {
      env, cwd: '/', encoding: 'utf8', timeout: 20_000, maxBuffer: 512 * 1024,
    });
    if (input !== undefined) {
      pending.child.stdin?.on('error', () => {});
      pending.child.stdin?.end(input);
    }
    return (await pending).stdout;
  },
};

const result = await discoverSystemBrowsers(undefined, io, { includeFirefox: true });
const firefox = result.observations.find(item => item.provider === 'firefox-system');
assert.ok(firefox?.state === 'found', 'Expected verified official mounted app: ' + JSON.stringify(firefox));
assert.ok(firefox.artifactArchitectures.includes('arm64'));
const expected = await run('/usr/libexec/PlistBuddy', [
  '-c', 'Print CFBundleShortVersionString', join(app, 'Contents', 'Info.plist'),
], { env: { PATH: '/usr/bin:/bin' }, timeout: 5_000, maxBuffer: 4096, encoding: 'utf8' });
assert.equal(expected.stdout.trim(), '153.9.0');
assert.equal(firefox.version, expected.stdout.trim());
console.log(JSON.stringify({
  provider: firefox.provider, state: firefox.state, version: firefox.version,
  artifactArchitectures: firefox.artifactArchitectures, metadataOnly: true,
}));
