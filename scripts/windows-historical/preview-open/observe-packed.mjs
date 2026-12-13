// Disposable CI evidence runner, not an installed or supported interface.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { link, mkdir, readFile, readdir, realpath, rename, rmdir, stat, symlink, truncate, unlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const version = '70.0.3538.0';
const revision = '587811';
const lower = value => value.toLowerCase();
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.GITHUB_REPOSITORY, 'amirkabiri/chvm');
assert.equal(process.env.GITHUB_EVENT_NAME, 'pull_request');
assert.equal(process.env.RUNNER_OS, 'Windows');
assert.equal(process.env.RUNNER_ARCH, 'X64');
assert.equal(lower(process.env.SystemRoot), 'c:\\windows');
const scratch = await realpath(process.env.CHVM_WINDOWS_M70_LOCAL_APP_DATA);
const root = await realpath(process.env.CHVM_WINDOWS_HISTORICAL_ROOT);
assert.equal(lower(dirname(root)), lower(scratch));
assert.match(basename(root), /^chvm-win-legacy-[a-f0-9]{32}$/);
const home = await realpath(join(root, 'browser home'));
assert.equal(lower(home), lower(process.env.CHVM_HOME));
const browserPath = join(home, 'installs', version, 'chrome.exe');
const cli = join(root, 'offline consumer', 'node_modules', 'chvm', 'dist', 'cli.cjs');
const control = join(root, 'network-control.exe');
for (const [actual, expected] of [
  [browserPath, process.env.CHVM_WINDOWS_M70_EXE],
  [cli, process.env.CHVM_WINDOWS_M70_CLI],
  [control, process.env.CHVM_WINDOWS_HISTORICAL_CONTROL],
]) {
  assert.equal(lower(actual), lower(expected));
  assert.equal(lower(await realpath(actual)), lower(actual));
}
const hash = createHash('sha256');
for await (const chunk of createReadStream(browserPath)) hash.update(chunk);
assert.equal(hash.digest('hex'), '1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674');

const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const observer = fileURLToPath(new URL('./check-renderer-token.ps1', import.meta.url));
const denyLog = join(root, 'unexpected-dispatch');
const configPath = join(root, 'config.json');
const launchLog = join(root, 'launch.json');
const preload = join(root, 'contained-launch.cjs');
await writeFile(preload, [
  "const assert = require('node:assert/strict');",
  "const child = require('node:child_process');",
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  "const config = JSON.parse(fs.readFileSync(process.env.CHVM_WINDOW_CONFIG, 'utf8'));",
  "const fail = () => { fs.appendFileSync(config.denyLog, 'unexpected dispatch\\n'); throw Error('Unexpected preview network or browser dispatch'); };",
  "globalThis.fetch = fail;",
  "require('node:net').Socket.prototype.connect = fail;",
  "for (const mod of [require('node:http'), require('node:https')]) { mod.request = fail; mod.get = fail; }",
  "const original = child.spawn;",
  "child.spawn = (file, args, options) => {",
  "  if (!['blank', 'loopback'].includes(config.mode) || typeof file !== 'string' || file.toLowerCase() !== config.browserPath.toLowerCase()) return fail();",
  "  if (options.shell !== false || options.detached !== true || options.stdio !== 'ignore' || args.length !== 2 || args[1] !== 'about:blank') return fail();",
  "  if (options.cwd.toLowerCase() !== path.dirname(config.browserPath).toLowerCase() || options.env.PATH !== 'C:\\\\Windows\\\\System32;C:\\\\Windows') return fail();",
  "  if (!args[0].startsWith('--user-data-dir=')) return fail();",
  "  const profile = args[0].slice('--user-data-dir='.length);",
  "  if (path.dirname(profile).toLowerCase() !== config.profiles.toLowerCase() || !/^preview-[a-z0-9]{6}$/i.test(path.basename(profile))) return fail();",
  "  assert.equal(fs.realpathSync(profile).toLowerCase(), profile.toLowerCase());",
  "  assert.deepEqual(fs.readdirSync(profile), []);",
  "  const runtime = config.mode === 'blank' ? args : [args[0],",
  "    '--disable-background-networking', '--disable-component-update', '--disable-quic',",
  "    '--no-first-run', '--no-default-browser-check',",
  "    '--proxy-server=http://127.0.0.1:' + config.proxyPort,",
  "    '--proxy-bypass-list=127.0.0.1', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',",
  "    'http://127.0.0.1:' + config.fixturePort + '/fixture/' + config.nonce];",
  "  const p = original(file, runtime, options);",
  "  assert.ok(Number.isSafeInteger(p.pid) && p.pid > 0);",
  "  fs.writeFileSync(config.launchLog, JSON.stringify({pid:p.pid, profile, image:file, requested:args, used:runtime}), {flag:'wx'});",
  "  return p;",
  "};",
].join('\n'));

const env = { ...process.env, CHVM_WINDOW_CONFIG: configPath };
const run = (args, overrides = {}) => exec(process.execPath, ['--require', preload, cli, ...args], {
  env: { ...env, ...overrides }, timeout: 20_000, windowsHide: true,
});
const explain = error => String(error?.stderr ?? '') + String(error?.stdout ?? '');
const refuse = (args, expected, overrides) => assert.rejects(run(args, overrides), error =>
  error.code === 1 && expected.test(explain(error)));
const noFile = path => assert.rejects(readFile(path), { code: 'ENOENT' });
const setMode = (mode, extra = {}) => writeFile(configPath, JSON.stringify({
  mode, browserPath, profiles: join(home, 'profiles'), denyLog, launchLog, ...extra,
}));
const getPowerShell = (code, params = {}) => exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', code], {
  env: { ...env, CHVM_WINDOW_EXE: browserPath, ...params }, timeout: 15_000, windowsHide: true,
});
const ownedCode = [
  "$ErrorActionPreference = 'Stop'",
  '$owned = @(Get-Process -ErrorAction Stop | Where-Object {',
  '  $_.Path -and [string]::Equals($_.Path, $env:CHVM_WINDOW_EXE, [StringComparison]::OrdinalIgnoreCase)',
  '})',
].join('\n');
async function countOwned() {
  const { stdout } = await getPowerShell(ownedCode + '\n$owned.Count');
  return Number(stdout.trim());
}
async function stopOwned() {
  await getPowerShell(ownedCode + '\nforeach ($p in $owned) { if (!$p.HasExited) { Stop-Process -InputObject $p -Force; $null = $p.WaitForExit(3000) } }');
  assert.equal(await countOwned(), 0, 'Owned browser image still running; keep outbound deny until VM teardown.');
}
async function verifyOwner(record, title) {
  await getPowerShell([
    "$ErrorActionPreference = 'Stop'",
    'for ($i = 0; $i -lt 35; $i++) {',
    '  $p = Get-Process -Id ([int]$env:CHVM_WINDOW_PID) -ErrorAction Stop',
    '  if ($p.Path -ine $env:CHVM_WINDOW_EXE) { throw "Owned browser image changed." }',
    '  if ($p.MainWindowHandle -ne 0 -and (!$env:CHVM_WINDOW_TITLE -or',
    '       $p.MainWindowTitle.StartsWith($env:CHVM_WINDOW_TITLE, [StringComparison]::Ordinal))) { exit 0 }',
    '  Start-Sleep -Milliseconds 200',
    '}',
    'throw "Expected a visible window belonging to the same browser PID."',
  ].join('\n'), { CHVM_WINDOW_PID: String(record.pid), CHVM_WINDOW_TITLE: title ?? '' });
  const { stdout } = await exec(powershell, [
    '-NoProfile', '-NonInteractive', '-File', observer, '-BrowserPid', String(record.pid),
    '-BrowserPath', browserPath, '-ProfilePath', record.profile, '-FixtureRoot', root, '-Mode', 'graphical',
  ], { timeout: 30_000, windowsHide: true });
  const token = JSON.parse(stdout);
  assert.equal(token.status, 'observed-restricted-renderer');
  assert.equal(token.browserPid, record.pid);
  assert.ok(token.rendererIntegrityRid < token.browserIntegrityRid);
  assert.ok(token.rendererRestrictedSidCount > token.browserRestrictedSidCount);
}

await setMode('refuse');
assert.equal((await run(['--version'])).stdout.trim(), process.env.CHVM_WINDOWS_M70_VERSION);
assert.equal(await countOwned(), 0);
const disabled = /preview is unavailable or not enabled/;
const cors = /must retain normal browser security/;
const needsInstall = /Install the Windows Chromium 70 preview explicitly/;
for (const query of [revision, version]) {
  await refuse(['open', query], disabled, { CHVM_WINDOWS_HISTORICAL_PREVIEW: '0' });
  await refuse(['open', query], disabled, { CHVM_WINDOWS_HISTORICAL_PREVIEW: '' });
}
for (const query of [revision, version, '70']) {
  await refuse(['open', query, '--disable-cors'], cors);
  await refuse(['open', '--disable-cors', query], cors);
}
await refuse(['open', '70'], /preview by exact revision/);
for (const name of ['latest', 'oldest']) await refuse(['open', name], /Version .* not found/);

const catalog = join(home, 'available.win_x64.json');
await writeFile(catalog, JSON.stringify([{version, chromium_main_branch_position: 587812, channel: 'Stable'}]));
try {
  await refuse(['open', revision], /preview conflicts with the ordinary Chromium catalog/);
} finally { await unlink(catalog); }

const registry = join(home, 'installed.json');
const parked = join(home, 'installed.qualification-parked');
await rename(registry, parked);
try {
  await refuse(['open', revision], needsInstall); // Production never auto-installs this archived build on open.
  await refuse(['open', revision], disabled, { CHVM_WINDOWS_HISTORICAL_PREVIEW: '0' });
  await refuse(['open', revision, '--disable-cors'], cors);
} finally { await rename(parked, registry); }
const saved = await readFile(registry);
const altered = JSON.parse(saved);
delete altered[version].windowsHistoricalPreview;
await writeFile(registry, JSON.stringify(altered));
try { await refuse(['open', revision], /preview receipt is invalid/); }
finally { await writeFile(registry, saved); }

const profiles = join(home, 'profiles');
const other = join(root, 'redirected owned case');
await mkdir(other);
await symlink(other, profiles, 'junction');
try { await refuse(['open', revision], /profile directory is redirected or invalid/); }
finally { await rmdir(profiles); await rmdir(other); }
await mkdir(profiles);
try {
  const { stdout } = await getPowerShell([
    "$ErrorActionPreference = 'Stop'",
    '$path = $env:CHVM_NEGATIVE_PROFILE',
    '$item = Get-Item -LiteralPath $path',
    'if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or',
    "    $path -ine (Join-Path $env:CHVM_HOME 'profiles')) { throw 'Unexpected synthetic profile directory.' }",
    '$acl = Get-Acl -LiteralPath $path',
    "$sid = [Security.Principal.SecurityIdentifier]::new('S-1-1-0')",
    "$rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,'Write','Allow')",
    '$acl.AddAccessRule($rule)',
    'Set-Acl -LiteralPath $path -AclObject $acl',
    '$active = Get-Acl -LiteralPath $path',
    'if (!@($active.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | Where-Object {',
    "  $_.IdentityReference -eq $sid -and $_.AccessControlType -eq 'Allow' -and",
    '  ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Write)',
    '}).Count) { throw "Could not verify the fixture-specific foreign write grant." }',
    "'insecure-fixture-profile=confirmed'",
  ].join('\n'), { CHVM_NEGATIVE_PROFILE: profiles });
  assert.equal(stdout.trim(), 'insecure-fixture-profile=confirmed');
  await refuse(['open', revision], /needs a direct, private local chvm home and profile/);
  assert.deepEqual(await readdir(profiles), []);
} finally { await rmdir(profiles); }
// The official companion is kept untouched at a reserved private sibling
// during the same-length inert replacement probe; it is restored before A/B.
const runtime = dirname(browserPath);
const companion = join(runtime, 'chrome.dll');
const heldCompanion = join(root, 'owned-exact-companion.dll');
const mirror = join(root, 'owned-companion-hardlink');
const { size: companionSize } = await stat(companion);
const companions = /preview runtime files did not match the reviewed build/;
await rename(companion, heldCompanion);
try {
  await writeFile(companion, 'NOT EXECUTABLE: inert companion shape test', { flag: 'wx' });
  await truncate(companion, companionSize);
  await refuse(['open', revision], companions);
} finally {
  await unlink(companion);
  await rename(heldCompanion, companion);
}
await link(companion, mirror);
try { await refuse(['open', revision], companions); }
finally { await unlink(mirror); }
await noFile(launchLog);
await noFile(denyLog);
assert.equal(await countOwned(), 0);
console.log('Launch negatives: off/unset, cold open, broad selectors, catalog collision, --disable-cors, wrong receipt, redirected and foreign-writable profiles, and replaced/hard-linked companions refused without network or launch.');

const nonce = randomBytes(24).toString('hex');
const title = 'Chromium compatibility ' + nonce;
const fixtureUri = '/fixture/' + nonce;
const proofUri = '/proof/' + nonce;
const controlUri = '/containment-control/' + nonce;
const html = '<!doctype html><meta charset="utf-8"><title>' + title + '</title>' +
  '<style nonce="' + nonce + '">#proof {display:block;width:97px}</style>' +
  '<div id="proof">Chromium compatibility</div><script nonce="' + nonce + '">' +
  'var r=new XMLHttpRequest();r.open("POST",' + JSON.stringify(proofUri) + ');' +
  'r.send(JSON.stringify({width:document.getElementById("proof").getBoundingClientRect().width}));</script>';
const ua = /(?:^|\s)Chrome\/70\.0\.3538\.0(?:\s|$)/;
let getCount = 0;
let postCount = 0;
let resolveProof, rejectProof, timer;
const proof = new Promise((resolve, reject) => { resolveProof = resolve; rejectProof = reject; });
const fixture = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === controlUri) { res.writeHead(204).end(); return; }
  if (!ua.test(req.headers['user-agent'] ?? '')) { res.writeHead(404).end(); return; }
  if (req.method === 'GET' && req.url === fixtureUri && !getCount++) {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'nonce-" + nonce +
        "'; script-src 'nonce-" + nonce + "'; connect-src 'self'",
    }).end(html);
    return;
  }
  if (req.method === 'POST' && req.url === proofUri && !postCount++) {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; if (body.length > 256) req.destroy(); });
    req.on('end', () => {
      res.writeHead(204).end();
      try { assert.deepEqual(JSON.parse(body), { width: 97 }); resolveProof(); }
      catch (error) { rejectProof(error); }
    });
    return;
  }
  res.writeHead(404).end();
});
const proxy = net.createServer(socket => socket.destroy());
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
async function launch(mode, extra = {}) {
  await setMode(mode, extra);
  const { stderr, stdout } = await run(['open', revision]);
  assert.match(stdout, /Opening Chromium 70\.0\.3538\.0/);
  assert.match(stderr, /Historical Chromium preview/);
  const record = JSON.parse(await readFile(launchLog));
  assert.equal(lower(record.image), lower(browserPath));
  assert.equal(record.requested[1], 'about:blank');
  return record;
}
try {
  const fixturePort = await listen(fixture);
  const proxyPort = await listen(proxy);
  await exec(control, [
    '--silent', '--output', 'NUL', '--fail', '--max-time', '6', '--noproxy', '*',
    'http://127.0.0.1:' + fixturePort + controlUri,
  ], { timeout: 8_000, windowsHide: true });
  console.log('Inert loopback control remained reachable under active image containment.');

  const blank = await launch('blank');
  assert.deepEqual(blank.used, blank.requested);
  await verifyOwner(blank);
  assert.equal(getCount, 0);
  assert.equal(postCount, 0);
  await noFile(denyLog);
  console.log('A: warm enabled packed production open launched about:blank with unchanged argv, a verified fresh private profile, an owned visible window, and a restricted renderer.');
  await stopOwned();
  await rename(launchLog, join(root, 'blank-launch.json'));

  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(
    'Loopback fixture timed out; GETs=' + getCount + ', POSTs=' + postCount)), 60_000); });
  const [local] = await Promise.all([
    launch('loopback', { nonce, fixturePort, proxyPort }),
    Promise.race([proof, deadline]),
  ]);
  assert.notEqual(local.profile, blank.profile);
  assert.equal(local.used.at(-1), 'http://127.0.0.1:' + fixturePort + fixtureUri);
  await verifyOwner(local, title);
  assert.equal(getCount, 1);
  assert.equal(postCount, 1);
  await noFile(denyLog);
  console.log('B: same packaged open dispatch in a separate fresh profile, with test-only loopback args, produced a 97 px layout, an owned fixture-titled window, and an attributable restricted renderer.');
} finally {
  clearTimeout(timer);
  try { await stopOwned(); }
  finally {
    fixture.closeAllConnections();
    fixture.close();
    proxy.close();
  }
}
