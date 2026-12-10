#!/usr/bin/env node
'use strict';
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
function run(home, sample) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' ||
      (sample !== 'first' && sample !== 'second') || typeof home !== 'string' ||
      !home.startsWith('/') || !home.endsWith('/.chvm-synthetic')) return false;
  const p = spawnSync(join(__dirname, 'probe'), [home, sample], {
    encoding: 'utf8', shell: false, timeout: 2000, maxBuffer: 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return p.status === 0 && p.stdout === 'synthetic-write-ok\n';
}
module.exports = { run };
if (require.main === module) process.exitCode = process.argv.length === 4 && run(process.argv[2], process.argv[3]) ? 0 : 1;
