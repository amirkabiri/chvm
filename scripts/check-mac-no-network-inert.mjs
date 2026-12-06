import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
assert.notEqual(process.getuid?.(), 0);
const run = promisify(execFile);
const sandbox = '/usr/bin/sandbox-exec';
const curl = '/usr/bin/curl';
const limits = { encoding: 'utf8', maxBuffer: 8192, timeout: 6000 };
await run(sandbox, ['-n', 'no-network', '/usr/bin/true'], limits);

// A nested restriction is a separate check; a failure does not make it
// acceptable to run a legacy Chromium with its own sandbox disabled.
try {
  await run(sandbox, ['-n', 'no-network', sandbox, '-n', 'no-network', '/usr/bin/true'], limits);
  console.log(JSON.stringify({ nestedNamedProfileApplied: true, browserExecuted: false }));
} catch (error) {
  console.log(JSON.stringify({ nestedNamedProfileApplied: false, probeExitCode: error?.code ?? null, browserExecuted: false }));
}


for (const host of ['127.0.0.1', '::1']) {
  const nonce = randomBytes(18).toString('hex');
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    response.end(request.url === '/' + nonce ? nonce : 'wrong fixture');
  });
  try {
    server.listen(0, host);
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const urlHost = host === '::1' ? '[::1]' : host;
    const args = [
      '--noproxy', '*', '--connect-timeout', '2', '--max-time', '3',
      '--fail', '--silent', '--show-error', 'http://' + urlHost + ':' + address.port + '/' + nonce,
    ];
    const before = await run(curl, args, limits);
    assert.equal(before.stdout, nonce);
    await assert.rejects(
      run(sandbox, ['-n', 'no-network', curl, ...args], limits),
      error => error?.code === 7 && error.stdout === '',
      'The constrained process must fail to connect, not time out or fail to start',
    );
    await assert.rejects(
      run(sandbox, ['-n', 'no-network', '/bin/sh', '-c',
        '"$@"; result=$?; exit "$result"', 'fixture', curl, ...args], limits),
      error => error?.code === 7 && error.stdout === '',
      'The same denial must apply to an ordinary child process',
    );
    const after = await run(curl, args, limits);
    assert.equal(after.stdout, nonce);
    assert.equal(requests, 2, 'The server must only receive the unrestricted controls');
    console.log(JSON.stringify({ host, controls: requests, restrictedConnectionDenied: true, childConnectionDenied: true, browserExecuted: false }));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
