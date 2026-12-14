import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { colorMixMarkup, colorMixProbe, colorMixStyles, validateColorMix }
  from '../native-color-mix.mjs';

const run = promisify(execFile);
const [scratch, cli, image, control, capture, output] = process.argv.slice(2);
assert.equal(process.platform + '/' + process.arch, 'win32/x64');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.GITHUB_REPOSITORY, 'amirkabiri/chvm');
assert.equal(process.env.GITHUB_HEAD_REF, 'test/readme-m138-owned-window');
assert.equal(process.env.CHVM_ERROR_REPORTING, '0');
assert.equal(process.env.CHVM_DISABLE_UPDATE_CHECK, '1');

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const temp = await realpath(process.env.RUNNER_TEMP);
const root = await realpath(scratch);
assert.ok(same(dirname(root), temp));
assert.match(basename(root), /^chvm-m138-stage-[a-f0-9]{32}$/);
assert.ok(same(await realpath(output), join(temp, 'chvm-m138-demo-evidence')));
const home = await realpath(process.env.CHVM_HOME);
assert.ok(same(home, join(root, 'browser-home')));
const label = '138.0.7204.185';
const runtimeVersion = '138.0.7204.0';
const profile = join(home, 'profiles', label);
const expected = [
  [cli, join(root, 'consumer', 'node_modules', 'chvm', 'dist', 'cli.cjs')],
  [image, join(home, 'installs', label, 'chrome.exe')],
  [control, join(root, 'inert-network-control.exe')],
  [capture, join(root, 'capture-owned-client.exe')],
];
for (const [actual, pinned] of expected) {
  assert.ok(same(actual, pinned) && same(await realpath(actual), pinned));
}

const nonce = randomBytes(12).toString('hex');
const title = 'chvm local Chromium demo ' + nonce;
const fixtureRoute = '/demo/' + nonce;
const reportRoute = '/rendered/' + nonce;
const controlRoute = '/control/' + nonce;

let acceptEvidence;
let rejectEvidence;
let deadline;
let requests = 0;
let replies = 0;
const evidence = new Promise((resolve, reject) => {
  acceptEvidence = resolve;
  rejectEvidence = reject;
});
const web = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === controlRoute) { res.writeHead(204).end(); return; }
  if (req.method === 'GET' && req.url === fixtureRoute && ++requests === 1) {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce +
        "'; style-src 'nonce-" + nonce + "'; connect-src 'self'",
    });
    res.end([
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>' + title + '</title>',
      '<style nonce="' + nonce + '">',
      '*{box-sizing:border-box} body{margin:0;padding:38px 52px;background:#17263b;color:#e8f0fb;',
      'font-family:Segoe UI,sans-serif} .kicker{color:#7ed9c7;font-weight:700;letter-spacing:.18em}',
      'h1{font-size:38px;line-height:1.1;margin:16px 0 9px} p{font-size:18px;line-height:1.45}',
      '#build{font-family:Consolas,monospace;color:#b3e1ff} .swatches{display:grid;gap:14px;',
      'grid-template-columns:repeat(3,1fr);margin:26px 0 0} .swatches div{min-height:90px;',
      'padding:16px;font-weight:700;font-size:17px;color:#17263b;border-radius:9px}',
      '#unstyled{display:none} #probe{width:141px;height:0} ',
      colorMixStyles, '</style><main>',
      '<div class="kicker">CHVM / LOCAL COMPATIBILITY TEST</div>',
      '<h1>Check a CSS fallback</h1><p id="build">Opening the pinned browser…</p>',
      '<p>Native <code>color-mix()</code> should match the fallback swatch on this build.</p>',
      '<div id="probe"></div><div class="swatches">', colorMixMarkup, '</div></main>',
      '<script nonce="' + nonce + '">',
      '(async () => {',
      'const hints = await navigator.userAgentData.getHighEntropyValues(["architecture","bitness","fullVersionList"]);',
      'const version = hints.fullVersionList.find(item => item.brand === "Chromium")?.version;',
      'document.querySelector("#build").textContent = "Chromium " + version + " · localhost";',
      colorMixProbe,
      'await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);',
      'const layout = document.querySelector("#probe").getBoundingClientRect().width;',
      'await fetch(' + JSON.stringify(reportRoute) +
        ', { method:"POST",body:JSON.stringify({version,hints,layout,colors,ua:navigator.userAgent}) });',
      '})();',
      '</script></html>',
    ].join('\n'));
  } else if (req.method === 'POST' && req.url === reportRoute && ++replies === 1) {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', text => {
      body += text;
      if (body.length > 4096) { req.destroy(); rejectEvidence(new Error('Oversized local report.')); }
    });
    req.on('end', () => {
      res.writeHead(204).end();
      try { acceptEvidence(JSON.parse(body)); } catch (error) { rejectEvidence(error); }
    });
  } else { res.writeHead(404).end(); }
});
const proxy = net.createServer(socket => socket.destroy());
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

try {
  const port = await listen(web);
  const proxyPort = await listen(proxy);
  await run(control, ['--silent', '--output', 'NUL', '--fail', '--max-time', '6', '--noproxy', '*',
    'http://127.0.0.1:' + port + controlRoute], { timeout: 8000, windowsHide: true });
  console.log('Inert loopback control remained reachable under active per-image denies.');

  const launchLog = join(root, 'launch.json');
  const preload = join(root, 'contained-observer.cjs');
  const settings = {
    image, profile, launchLog, flags: [
      '--disable-background-networking', '--disable-component-update', '--disable-quic',
      '--no-first-run', '--no-default-browser-check', '--window-size=960,620',
      '--force-device-scale-factor=1', '--proxy-server=http://127.0.0.1:' + proxyPort,
      '--proxy-bypass-list=127.0.0.1', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      'http://127.0.0.1:' + port + fixtureRoute,
    ],
  };
  await writeFile(preload, [
    "const assert = require('node:assert/strict');",
    "const child = require('node:child_process');",
    "const fs = require('node:fs');",
    "const settings = " + JSON.stringify(settings) + ";",
    "const fail = () => { throw new Error('Unexpected CLI network request or child dispatch'); };",
    "globalThis.fetch = fail;",
    "require('node:net').Socket.prototype.connect = fail;",
    "for (const mod of [require('node:http'), require('node:https')]) { mod.request = fail; mod.get = fail; }",
    "const spawn = child.spawn;",
    "let dispatched = false;",
    "child.spawn = (file, args, options) => {",
    "  if (dispatched || typeof file !== 'string' || file.toLowerCase() !== settings.image.toLowerCase()) return fail();",
    "  assert.equal(options.shell, false);",
    "  assert.equal(options.detached, true);",
    "  assert.equal(options.stdio, 'ignore');",
    "  assert.equal(args.length, 1);",
    "  assert.equal(args[0].toLowerCase(), ('--user-data-dir=' + settings.profile).toLowerCase());",
    "  assert.equal(fs.realpathSync(settings.profile).toLowerCase(), settings.profile.toLowerCase());",
    "  assert.deepEqual(fs.readdirSync(settings.profile), []);",
    "  dispatched = true;",
    "  const proc = spawn(file, args.concat(settings.flags), options);",
    "  assert.ok(Number.isSafeInteger(proc.pid) && proc.pid > 0);",
    "  fs.writeFileSync(settings.launchLog, JSON.stringify({pid:proc.pid,image:file,profile:settings.profile}), {flag:'wx'});",
    "  return proc;",
    "};",
  ].join('\n'), { flag: 'wx' });

  const timeout = new Promise((_, reject) => {
    deadline = setTimeout(() => reject(new Error('Expected loopback render did not arrive.')), 60000);
  });
  const [launch, report] = await Promise.all([
    run(process.execPath, ['--require', preload, cli, 'open', '138'], { timeout: 15000, windowsHide: true }),
    Promise.race([evidence, timeout]),
  ]);
  assert.equal(launch.stderr, '');
  assert.equal(launch.stdout.trim(), 'Opening Chromium ' + label + '...');
  const p = JSON.parse(await readFile(launchLog, 'utf8'));
  assert.ok(same(p.image, image) && same(p.profile, profile));
  assert.ok(Number.isSafeInteger(p.pid) && p.pid > 0);
  assert.equal(requests, 1);
  assert.equal(replies, 1);
  assert.equal(report.version, runtimeVersion);
  assert.doesNotMatch(report.ua, /HeadlessChrome/);
  assert.equal(report.hints.architecture, 'x86');
  assert.equal(report.hints.bitness, '64');
  assert.equal(report.layout, 141);
  validateColorMix(report.colors, true);

  // Confirm the live PID's OS command line identifies the same fresh profile;
  // the capture helper separately binds its HWND to this PID and exact image.
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference='Stop'",
    "$owned = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $env:CHVM_CAPTURE_PID)",
    "if ($null -eq $owned -or $owned.ExecutablePath -ine $env:CHVM_CAPTURE_IMAGE -or",
    "  -not ($owned.CommandLine -match ('(?:^|\\s)\"?--user-data-dir=' + [regex]::Escape($env:CHVM_CAPTURE_PROFILE) +'\"?(?:\\s|$)'))) { exit 1 }",
  ].join('\n')], {
    env: { ...process.env, CHVM_CAPTURE_PID: String(p.pid), CHVM_CAPTURE_IMAGE: image, CHVM_CAPTURE_PROFILE: profile },
    timeout: 7000, windowsHide: true,
  });
  const png = join(output, 'owned-client.png');
  await run(capture, [String(p.pid), image, title, png], { timeout: 12000, windowsHide: true });
  const bytes = await readFile(png);
  assert.ok(bytes.length > 500 && bytes.length < 900_000);
  const text = '$ chvm open 138\n' + launch.stdout.trim() + '\n' +
    'Verified browser: Chromium ' + runtimeVersion + '. Fixture: local CSS color-mix comparison.\n';
  await writeFile(join(output, 'console.txt'), text, { flag: 'wx' });
  console.log(text.trimEnd());
  console.log('Verified owned client PNG SHA-256 ' + createHash('sha256').update(bytes).digest('hex'));
  // Transfer fallback for an inaccessible artifact. Only the verified exact
  // fixture window's client image is eligible, never any provider/debug data.
  if (bytes.length <= 80_000) {
    const encoded = bytes.toString('base64');
    for (let offset = 0; offset < encoded.length; offset += 2400) {
      console.log('CHVM_M138_OWNED_PNG ' + encoded.slice(offset, offset + 2400));
    }
  }
} finally {
  clearTimeout(deadline);
  web.closeAllConnections();
  web.close();
  proxy.close();
}
