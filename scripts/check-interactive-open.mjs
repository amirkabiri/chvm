import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { colorMixMarkup, colorMixProbe, colorMixStyles, validateColorMix } from './fixtures/native-color-mix.mjs';

const snapshots = new Map([
  ['1048383', { versionLabel: '108.0.5306.0', browserVersion: '108.0.5306.0', colorMix: false }],
  ['1465706', { versionLabel: '138.0.7204.185', browserVersion: '138.0.7204.0', colorMix: true }],
]);
const [pkg, revision = '1465706', installedHome] = process.argv.slice(2);
const snapshot = snapshots.get(revision);
assert.ok(pkg && snapshot && process.argv.length <= 5, 'Expected package directory, optional exact revision and installed home');
const { versionLabel, browserVersion } = snapshot;
const mac = process.platform === 'darwin' && process.arch === 'arm64';
const windows = process.platform === 'win32' && process.arch === 'x64';
const call = promisify(execFile);
assert.ok(mac || windows);
assert.equal(process.env.RUNNER_ARCH, mac ? 'ARM64' : 'X64');
const powershell = windows
  ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : '';

function listen(server) {
  return new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => accept(server.address().port));
  });
}

function ownedMacProcesses(executable, profile) {
  const output = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 5000 });
  return output.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    return match?.[2].startsWith(executable + ' --user-data-dir=' + profile + ' ')
      ? [{ pid: Number(match[1]), command: match[2] }] : [];
  });
}

function ownedMacPids(executable, profile) {
  return ownedMacProcesses(executable, profile).map(({ pid }) => pid);
}

const winProcessFilter = [
  "$ErrorActionPreference = 'Stop'",
  '$expected = $env:CHVM_INTERACTIVE_EXE',
  '$owned = Get-Process -Name chrome -ErrorAction SilentlyContinue | Where-Object {',
  '  [String]::Equals($_.Path, $expected, [StringComparison]::OrdinalIgnoreCase)',
  '}',
];
function runWinProbe(executable, terminalCommand) {
  return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    [...winProcessFilter, terminalCommand].join('\n')], {
    encoding: 'utf8', timeout: 8000,
    env: { ...process.env, CHVM_INTERACTIVE_EXE: executable },
  }).trim();
}

const probeSource = [
  'import CoreGraphics',
  'import Foundation',
  'let pids = Set(CommandLine.arguments.dropFirst().compactMap { Int($0) })',
  'let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []',
  'let count = windows.filter { window in',
  '  guard let owner = window[kCGWindowOwnerPID as String] as? NSNumber,',
  '        pids.contains(owner.intValue),',
  '        (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,',
  '        let bounds = window[kCGWindowBounds as String] as? [String: Any],',
  '        let width = bounds["Width"] as? NSNumber,',
  '        let height = bounds["Height"] as? NSNumber else { return false }',
  '  return width.doubleValue > 100 && height.doubleValue > 100',
  '}.count',
  'print(count)',
].join('\n');

function visibleWindowCount(executable, profile, macProbe) {
  if (windows) {
    return Number(runWinProbe(executable, '@($owned | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }).Count'));
  }
  const pids = ownedMacPids(executable, profile);
  if (!pids.length) return 0;
  return Number(execFileSync(macProbe, pids.map(String), {
    encoding: 'utf8', timeout: 5000,
  }).trim());
}

function stopOwnedBrowser(executable, profile) {
  if (windows) {
    runWinProbe(executable, '$owned | ForEach-Object { try { $_.Kill() } catch { if (!$_.HasExited) { throw } } }');
  } else {
    for (const pid of ownedMacPids(executable, profile)) {
      try { process.kill(pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
}

const packageInfo = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'));
assert.equal(packageInfo.name, 'chvm');
const bin = resolve(pkg, 'dist', 'cli.cjs');
const scratch = await realpath(await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'chvm interactive ')));
// For a published-package replay the workflow owns this independently provisioned
// runner-temporary home, including both installs; never delete it here.
const home = installedHome ? await realpath(installedHome) : join(scratch, 'home with spaces');
if (installedHome) {
  const temporaryRoot = await realpath(process.env.RUNNER_TEMP || tmpdir());
  assert.ok(home.startsWith(temporaryRoot + (mac ? '/' : '\\')), 'Replay home must be under runner temporary storage');
}
const profile = join(home, 'profiles', versionLabel);
const launchLog = join(scratch, 'launch.json');
const nonce = randomBytes(20).toString('hex');
const denyProxy = net.createServer(socket => socket.destroy());
let acceptEvidence;
let rejectEvidence;
let deadline;
let executable;
let fixtureGets = 0;
let fixtureReports = 0;
const evidence = new Promise((accept, reject) => {
  acceptEvidence = accept;
  rejectEvidence = reject;
});
const web = http.createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/fixture/' + nonce) {
    fixtureGets++;
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce +
        "'; style-src 'nonce-" + nonce + "'; connect-src 'self'",
    });
    response.end([
      '<!doctype html><meta charset="utf-8"><title>chvm interactive fixture</title>',
      '<style nonce="' + nonce + '">#probe { width: 141px; }',
      colorMixStyles,
      '</style><div id="probe"></div>',
      colorMixMarkup,
      '<script nonce="' + nonce + '">',
      ' (async () => {',
      '   const probe = document.getElementById("probe");',
      '   probe.textContent = "interactive fixture rendered";',
      '   const layout = probe.getBoundingClientRect().width;',
      '   const hints = await navigator.userAgentData.getHighEntropyValues(["architecture", "bitness", "fullVersionList", "uaFullVersion"]);',
      colorMixProbe,
      '   await fetch("/evidence/' + nonce + '", { method: "POST",',
      '     body: JSON.stringify({ layout, hints, ua: navigator.userAgent, text: probe.textContent, colors }) });',
      ' })();',
      '</script>',
    ].join('\n'));
  } else if (request.method === 'POST' && request.url === '/evidence/' + nonce) {
    fixtureReports++;
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => {
      body += chunk;
      if (body.length > 16_384) request.destroy();
    });
    request.on('end', () => {
      response.writeHead(204).end();
      try { acceptEvidence(JSON.parse(body)); } catch (error) { rejectEvidence(error); }
    });
  } else {
    response.writeHead(404).end();
  }
});

try {
  const env = { ...process.env, CHVM_HOME: home, NO_COLOR: '1' };
  const run = (...args) => execFileSync(process.execPath, [bin, ...args], {
    env, encoding: 'utf8', timeout: 360_000, windowsHide: true,
  });
  assert.equal(run('--version').trim(), packageInfo.version);
  if (!installedHome) {
    run('update');
    run('install', revision);
  }
  const record = JSON.parse(run('ls', '--json')).installed[versionLabel];
  assert.equal(record.revision, revision);
  const app = record.path;
  executable = await realpath(mac ? join(app, 'Contents', 'MacOS', 'Chromium') : join(app, 'chrome.exe'));
  assert.ok(executable.startsWith(join(home, 'installs') + (mac ? '/' : '\\')));
  assert.equal(run('which', revision).trim(), executable);
  // Remove only this private test's cached manifest to exercise the offline installed path.
  if (!installedHome) {
    await rm(join(home, mac ? 'available.mac_arm.json' : 'available.win_x64.json'));
    const offline = JSON.parse(run('ls', '--json'));
    assert.deepEqual(offline.available, []);
    assert.deepEqual(offline.installed[versionLabel], record);
  }

  let macProbe;
  if (mac) {
    // Use the typed CoreGraphics API instead of interpreting a bridged CFArray.
    const source = join(scratch, 'visible-window.swift');
    macProbe = join(scratch, 'visible-window');
    await writeFile(source, probeSource);
    await call('/usr/bin/swiftc', [source, '-o', macProbe], { timeout: 60_000 });
  }
  const proxyPort = await listen(denyProxy);
  const pagePort = await listen(web);
  const fixtureUrl = 'http://127.0.0.1:' + pagePort + '/fixture/' + nonce;
  const expectedArgs = mac
    ? ['-n', '-a', await realpath(app), '--args', '--user-data-dir=' + profile]
    : ['--user-data-dir=' + profile];
  const runtime = [
    '--disable-background-networking', '--disable-component-update',
    '--no-first-run', '--no-default-browser-check',
    '--proxy-server=http://127.0.0.1:' + proxyPort,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    fixtureUrl,
  ];
  const preload = join(scratch, 'loopback-only.cjs');
  // Observe the real argv, then append fixture setup. The CLI has no test-only
  // flags and we do not alter its bundle/binary, profile, shell, or sandbox choice.
  const config = {
    expectedArgs, runtime, launchLog, expectedFile: mac ? '/usr/bin/open' : executable,
    expectedMetadata: mac ? join(await realpath(app), 'Contents', 'Info.plist') : null,
  };
  await writeFile(preload, [
    "const assert = require('node:assert/strict');",
    "const child = require('node:child_process');",
    "const fs = require('node:fs');",
    "const config = " + JSON.stringify(config) + ";",
    "const check = (file, args, options) => {",
    "  assert.equal(file, config.expectedFile);",
    "  assert.deepEqual(args, config.expectedArgs);",
    "  assert.equal(options.shell, false);",
    "  fs.writeFileSync(config.launchLog, JSON.stringify({ file, args }));",
    "};",
    "if (process.platform === 'darwin') {",
    "  const original = child.execFile;",
    "  child.execFile = (file, args, options, callback) => {",
    "    if (file === '/usr/libexec/PlistBuddy') {",
    "      assert.deepEqual(args, ['-c', 'Print :CFBundleExecutable', config.expectedMetadata]);",
    "      assert.equal(options.shell, false);",
    "      return original(file, args, options, callback);",
    "    }",
    "    check(file, args, options); return original(file, args.concat(config.runtime), options, callback);",
    "  };",
    "} else {",
    "  const original = child.spawn;",
    "  child.spawn = (file, args, options) => {",
    "    check(file, args, options); return original(file, args.concat(config.runtime), options);",
    "  };",
    "}",
  ].join('\n'));

  const timer = new Promise((_, reject) => {
    deadline = setTimeout(() => {
      let visible;
      try { visible = visibleWindowCount(executable, profile, macProbe); } catch { visible = "unknown"; }
      let argvObservation = '';
      if (mac) {
        try {
          const owned = ownedMacProcesses(executable, profile);
          const withFixtureArg = owned.filter(({ command }) => command.endsWith(' ' + fixtureUrl)).length;
          argvObservation = `, owned browser processes: ${owned.length}, with fixture argument: ${withFixtureArg}`;
        } catch { argvObservation = ', owned browser processes: unknown'; }
      }
      reject(new Error(`No local fixture result (page requests: ${fixtureGets}, reports: ${fixtureReports}, visible windows: ${visible}${argvObservation})`));
    }, 60000);
  });
  const [launch, rendered] = await Promise.all([
    call(process.execPath, ['--require', preload, bin, 'open', revision], { env, timeout: 20000, windowsHide: true }),
    Promise.race([evidence, timer]),
  ]);
  assert.match(launch.stdout, new RegExp('Opening Chromium ' + versionLabel.replaceAll('.', '\\.')));
  assert.equal(launch.stderr, '');
  assert.equal(JSON.parse(await readFile(launchLog, 'utf8')).file, config.expectedFile);
  assert.equal(rendered.text, 'interactive fixture rendered');
  assert.equal(rendered.layout, 141);
  assert.doesNotMatch(rendered.ua, /HeadlessChrome/i);
  assert.equal(rendered.hints.architecture, mac ? 'arm' : 'x86');
  assert.equal(rendered.hints.bitness, '64');
  const reportedVersion = rendered.hints.fullVersionList?.find(entry => entry.brand === 'Chromium')?.version
    ?? rendered.hints.uaFullVersion;
  assert.equal(reportedVersion, browserVersion);
  validateColorMix(rendered.colors, snapshot.colorMix);

  console.log('Interactive Chromium returned the expected browser version, architecture and loopback layout.');
  let visible = 0;
  for (let attempt = 0; attempt < 10 && !visible; attempt++) {
    visible = visibleWindowCount(executable, profile, macProbe);
    if (!visible) await delay(500);
  }
  assert.ok(visible > 0, 'Fixture rendered but no visible window was confirmed for the managed browser.');
  const message = 'Packaged chvm ' + packageInfo.version + ' open ' + revision + ' launched Chromium ' +
    browserVersion + ' (' + process.platform + '/' + process.arch +
    ') with a visible native window and rendered the loopback fixture.'
    + ' color-mix supported=' + rendered.colors.supported;
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, message + '\n');
} finally {
  clearTimeout(deadline);
  try {
    if (executable) {
      stopOwnedBrowser(executable, profile);
    }
  } finally {
    web.closeAllConnections();
    web.close();
    denyProxy.close();
    await rm(scratch, { force: true, recursive: true, maxRetries: 8, retryDelay: 300 });
  }
}
