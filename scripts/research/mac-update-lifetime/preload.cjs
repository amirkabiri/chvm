const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { env } = process;
assert.equal(env.FIXTURE_ROLE, 'parent');
const name = file => join(env.FIXTURE_HOME, file);
const write = (file, value) =>
  fs.writeFileSync(name(file), value, { flag: 'wx', mode: 0o600 });

const deny = () => {
  write('unexpected-network', 'denied');
  throw new Error('Unexpected network in update lifetime test');
};
require('node:net').Socket.prototype.connect = deny;
require('node:tls').connect = deny;
require('node:http').request = deny;
require('node:https').request = deny;
globalThis.fetch = async (url, options) => {
  if (
    url !==
    `https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest/${env.FIXTURE_TARGET}.json`
  )
    return deny();
  assert.equal(options.headers.get('Cache-Control'), 'no-cache');
  return new Response(null, { status: 503 });
};
require('node:module').syncBuiltinESMExports();
if (env.FIXTURE_OBSERVE === '1') {
  // The fixture observer owns its own outcome in both parent variants.
  // This is separate from the native-signal case, which adds no observer.
  let observed = false;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      fs.appendFileSync(name('observed'), signal + '\n', { mode: 0o600 });
      if (!observed) {
        observed = true;
        // Keep the observer alive long enough to detect ordinary double
        // delivery independently of the original signal callback.
        setTimeout(() => process.exit(signal === 'SIGINT' ? 130 : 143), 75);
      }
    });
  }
}
