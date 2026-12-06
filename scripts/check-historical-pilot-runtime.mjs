import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFile, lstat, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { colorMixMarkup, colorMixProbe, colorMixStyles, validateColorMix } from './fixtures/native-color-mix.mjs';

const snapshots = [
  { revision: '1465706', catalogVersion: '138.0.7204.185', browserVersion: '138.0.7204.0',
    headless: '--headless=new', colorMix: true },
  { revision: '1048383', catalogVersion: '108.0.5306.0', browserVersion: '108.0.5306.0',
    headless: '--headless=chrome', macHeadless: '--headless', colorMix: false },
];
// A deliberate research pair, not provider data. Order is the gate: the
// older guest must not start unless the same-job M108 control has succeeded.
const cssMaxResearchSnapshots = [
  { revision: '1048383', browserVersion: '108.0.5306.0', headless: '--headless=chrome',
    cssMax: { width: 140, supported: true } },
  { revision: '664998', browserVersion: '76.0.3809.0', headless: '--headless',
    cssMax: { width: 100, supported: false }, legacyUserAgent: true },
];
// Exact official bytes measured separately from the original rendering run.
// These pins are confined to the optional research harness, not the catalog.
const cssMaxArchivePins = {
  '1048383': {
    generation: '1663421320473480', bytes: 199785786,
    sha256: 'd3b31da43c035190d532f91298506ba64896ff24a19184233fa6b9194bce9b82',
  },
  '664998': {
    generation: '1559265393045561', bytes: 147359781,
    sha256: '2856c7bbf1a0bf682c772f6d553273dc26ff46d9d8bdf7915f236cb232302da8',
  },
};
const targets = {
  'darwin-arm64': {
    runnerArch: 'ARM64', clientArch: 'arm', catalog: 'mac_arm',
    assetPrefix: 'Mac_Arm', archive: 'chrome-mac.zip',
    executable: ['Contents', 'MacOS', 'Chromium'],
  },
  'win32-x64': {
    runnerArch: 'X64', clientArch: 'x86', catalog: 'win_x64',
    assetPrefix: 'Win_x64', archive: 'chrome-win.zip',
    executable: ['chrome.exe'],
  },
};

function fixture(nonce) {
  return [
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>chvm smoke</title>',
    '<style nonce="' + nonce + '">#probe { display: block; width: 120px; }',
    colorMixStyles,
    '</style>',
    '<body><div id="probe"></div>',
    colorMixMarkup,
    '<script nonce="' + nonce + '">',
    '(async () => {',
    '  const probe = document.getElementById("probe");',
    '  probe.textContent = "chvm native smoke rendered";',
    '  const width = probe.getBoundingClientRect().width;',
    '  try {',
    colorMixProbe,
    '    const hints = await navigator.userAgentData.getHighEntropyValues(',
    '      ["architecture", "bitness", "fullVersionList", "uaFullVersion", "wow64"]);',
    '    await fetch("/evidence/' + nonce + '", { method: "POST",',
    '      headers: { "Content-Type": "application/json" },',
    '      body: JSON.stringify({ width, text: probe.textContent, hints, userAgent: navigator.userAgent, colors }) });',
    '  } catch (error) {',
    '    await fetch("/evidence/' + nonce + '", { method: "POST",',
    '      body: JSON.stringify({ error: String(error) }) });',
    '  }',
    '})();',
    '</script></body></html>',
  ].join('\n');
}

function cssMaxFixture(nonce) {
  return [
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>chvm local CSS max research</title>',
    '<style nonce="' + nonce + '">#probe { display: block; width: 100px; width: max(120px, 140px); }</style>',
    '<body><div id="probe">Local CSS max fixture</div>',
    '<script nonce="' + nonce + '">',
    '(async () => {',
    '  const hints = navigator.userAgentData',
    '    ? await navigator.userAgentData.getHighEntropyValues(["architecture", "bitness", "fullVersionList", "uaFullVersion", "wow64"])',
    '    : null;',
    '  const width = document.getElementById("probe").getBoundingClientRect().width;',
    '  const supported = CSS.supports("width", "max(120px, 140px)");',
    '  await fetch("/evidence/' + nonce + '", { method: "POST", headers: { "Content-Type": "application/json" },',
    '    body: JSON.stringify({ width, supported, hints, userAgent: navigator.userAgent }) });',
    '})();',
    '</script></body></html>',
  ].join('\n');
}

function validateCssMaxRender(result, requestUserAgent, snapshot) {
  assert.equal(typeof result.userAgent, 'string', 'Missing user agent from the live guest');
  assert.equal(result.userAgent, requestUserAgent, 'HTTP and browser user agents differ');
  const uaVersion = result.userAgent.match(/(?:HeadlessChrome|Chrome)\/(\d+\.\d+\.\d+\.\d+)/)?.[1];
  assert.ok(uaVersion, 'Guest did not report a full browser user-agent version');
  const hints = result.hints;
  let fullVersion;
  if (snapshot.legacyUserAgent) {
    // The legacy guest predates UA Client Hints. Native image attribution
    // and PE checks are separate; this uses its own unmodified full UA.
    fullVersion = uaVersion;
  } else {
    const hintsVersion = hints?.fullVersionList?.find(entry => entry.brand === 'Chromium')?.version;
    fullVersion = hintsVersion ?? hints?.uaFullVersion;
    assert.equal(hints?.architecture, 'x86');
    assert.equal(hints?.bitness, '64');
    assert.notEqual(hints?.wow64, true);
    assert.equal(uaVersion.split('.')[0], fullVersion?.split('.')[0], 'User-agent milestone contradicts client hints');
  }
  assert.equal(fullVersion, snapshot.browserVersion, 'Running snapshot does not match the research pin');
  const cssMax = { width: result.width, supported: result.supported };
  assert.deepEqual(cssMax, snapshot.cssMax, 'CSS max fixture did not report the expected layout and CSS.supports result');
  return { fullVersion, userAgent: result.userAgent, hints, cssMax };
}

async function listen(server) {
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', accept);
  });
  return server.address().port;
}

function childExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

async function stopBrowser(browser, executable) {
  if (!browser?.pid) return;
  if (process.platform === 'win32') {
    if (!childExited(browser)) {
      const taskkill = join(process.env.SystemRoot, 'System32', 'taskkill.exe');
      try {
        execFileSync(taskkill, ['/PID', String(browser.pid), '/T', '/F'], {
          timeout: 5_000, stdio: 'ignore', windowsHide: true,
        });
      } catch {
        // If the initial parent exited during taskkill, target only the private executable below.
      }
    }
    const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
      "$ErrorActionPreference = 'Stop'",
      '$comparison = [StringComparison]::OrdinalIgnoreCase',
      'for ($i = 0; $i -lt 3; $i++) {',
      '  Get-Process -Name chrome -ErrorAction SilentlyContinue | ForEach-Object {',
      '    if ([String]::Equals($_.Path, $env:CHVM_SMOKE_PRIVATE_EXE, $comparison)) {',
      '      $owned = $_',
      '      try { $owned.Kill() } catch { if (!$owned.HasExited) { throw } }',
      '    }',
      '  }',
      '  Start-Sleep -Milliseconds 100',
      '}',
    ].join('\n')], {
      timeout: 10_000, stdio: 'ignore', windowsHide: true,
      env: { ...process.env, CHVM_SMOKE_PRIVATE_EXE: executable },
    });
  } else {
    try {
      process.kill(-browser.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  for (let i = 0; i < 20 && !childExited(browser); i++) await sleep(100);
  assert.ok(childExited(browser), 'Chromium process did not exit after cleanup');
}

async function executableArchitectures(executable) {
  if (process.platform === 'darwin') {
    return execFileSync('/usr/bin/lipo', ['-archs', executable], {
      encoding: 'utf8', timeout: 10_000,
    }).trim().split(/\s+/);
  }
  const pe = await open(executable, 'r');
  try {
    const dos = Buffer.alloc(64);
    const header = Buffer.alloc(6);
    assert.equal((await pe.read(dos, 0, dos.length, 0)).bytesRead, dos.length);
    assert.equal(dos.toString('ascii', 0, 2), 'MZ');
    assert.equal((await pe.read(header, 0, header.length, dos.readUInt32LE(60))).bytesRead, header.length);
    assert.equal(header.toString('hex', 0, 4), '50450000', 'Expected a PE executable');
    assert.equal(header.readUInt16LE(4), 0x8664, 'PE machine must be AMD64');
    return ['x64'];
  } finally {
    await pe.close();
  }
}

function validateRender(result, target, snapshot) {
  assert.ok(!result.error, 'Fixture could not report browser metadata: ' + result.error);
  assert.equal(result.text, 'chvm native smoke rendered');
  assert.equal(result.width, 120, 'Browser must calculate the fixture layout');
  const classicMac = target.runnerArch === 'ARM64' && snapshot.macHeadless === '--headless';
  const architectureHint = result.hints?.architecture;
  const bitnessHint = result.hints?.bitness;
  // M108's classic macOS mode can omit these hints. That case separately
  // requires an ARM64-only Mach-O and a successful native render.
  if (!classicMac || architectureHint) {
    assert.equal(architectureHint, target.clientArch, 'Unexpected browser-reported architecture');
  }
  if (!classicMac || bitnessHint) assert.equal(bitnessHint, '64', 'Browser must be 64-bit');
  assert.notEqual(result.hints?.wow64, true, 'Browser is running under WOW64');
  let fullVersion = result.hints?.fullVersionList?.find(entry => entry.brand === 'Chromium')?.version
    ?? result.hints?.uaFullVersion;
  if (classicMac && (!fullVersion || /\.0\.0$/.test(fullVersion))) {
    fullVersion = result.userAgent?.match(/(?:HeadlessChrome|Chrome)\/(\d+\.\d+\.\d+\.\d+)/)?.[1];
  }
  assert.match(fullVersion ?? '', /^\d+\.\d+\.\d+\.\d+$/, 'Browser did not report a full version');
  assert.equal(fullVersion, snapshot.browserVersion, 'Running snapshot version does not match the pinned artifact');
  validateColorMix(result.colors, snapshot.colorMix);
  return { fullVersion, userAgent: result.userAgent, hints: result.hints, layoutWidth: result.width, colors: result.colors };
}

async function inspectWindowsRenderer(browser, executable, profile) {
  assert.ok(browser.pid && !childExited(browser), 'The attributed browser must still be running');
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const observer = fileURLToPath(new URL('./check-windows-renderer-token.ps1', import.meta.url));
  const { stdout } = await promisify(execFile)(shell, [
    '-NoProfile', '-NonInteractive', '-File', observer,
    '-BrowserPid', String(browser.pid), '-BrowserPath', executable, '-ProfilePath', profile,
  ], { encoding: 'utf8', timeout: 45_000, windowsHide: true });
  const result = JSON.parse(stdout);
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.status, 'observed-restricted-renderer');
  assert.equal(result.browserPid, browser.pid);
  assert.ok(Number.isSafeInteger(result.rendererPid) && result.rendererPid > 0 && result.rendererPid !== browser.pid);
  for (const value of [result.rendererIntegrityRid, result.browserIntegrityRid,
    result.rendererRestrictedSidCount, result.browserRestrictedSidCount]) {
    assert.ok(Number.isSafeInteger(value) && value >= 0, 'Token observation must be numeric');
  }
  assert.ok(result.rendererIntegrityRid < result.browserIntegrityRid);
  assert.ok(result.rendererRestrictedSidCount > result.browserRestrictedSidCount);
  return result;
}

async function observeBrowser(executable, profile, target, snapshot, rendererControl) {
  const nonce = randomBytes(24).toString('hex');
  // Restrict browser traffic with a local reject proxy and blocked hostname resolution.
  // This is browser configuration, not a host firewall; Chromium's loopback bypass serves the fixture.
  const denyProxy = net.createServer(socket => socket.destroy());
  let receive;
  let rejectEvidence;
  const evidence = new Promise((resolve, reject) => {
    receive = resolve;
    rejectEvidence = reject;
  });
  let fixtureRequests = 0;
  let evidenceRequests = 0;
  let legacyTokenObservation;
  const localPage = http.createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/fixture/' + nonce) {
      fixtureRequests++;
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce +
          "'; style-src 'nonce-" + nonce + "'; connect-src 'self'",
      });
      const html = snapshot.cssMax ? cssMaxFixture(nonce) : fixture(nonce);
      if (snapshot.legacyUserAgent && !legacyTokenObservation) {
        // Old headless can exit once navigation is complete. Keep this one
        // local response open while the read-only observer samples the guest.
        response.write(html);
        legacyTokenObservation = inspectWindowsRenderer(browser, executable, profile);
        legacyTokenObservation.then(
          () => response.end(),
          error => { response.end(); rejectEvidence(error); }
        );
      } else {
        response.end(html);
      }
    } else if (request.method === 'POST' && request.url === '/evidence/' + nonce) {
      evidenceRequests++;
      let body = '';
      request.setEncoding('utf8');
      request.on('data', chunk => {
        body += chunk;
        if (body.length > 16_384) request.destroy();
      });
      request.on('end', () => {
        response.writeHead(204).end();
        try {
          const result = JSON.parse(body);
          receive(snapshot.cssMax
            ? validateCssMaxRender(result, request.headers['user-agent'], snapshot)
            : validateRender(result, target, snapshot));
        } catch (error) {
          rejectEvidence(error);
        }
      });
    } else {
      response.writeHead(404).end();
    }
  });

  let browser;
  let deadline;
  let stderr = '';
  try {
    const proxyPort = await listen(denyProxy);
    const pagePort = await listen(localPage);
    browser = spawn(executable, [
      (process.platform === 'darwin' && snapshot.macHeadless) || snapshot.headless,
      '--enable-logging=stderr',
      '--user-data-dir=' + profile,
      '--disable-background-networking',
      '--disable-component-update',
      '--no-first-run',
      '--no-default-browser-check',
      '--proxy-server=http://127.0.0.1:' + proxyPort,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      'http://127.0.0.1:' + pagePort + '/fixture/' + nonce,
    ], {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    browser.stderr.setEncoding('utf8');
    browser.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6_000); });
    const exited = new Promise((_, reject) => {
      browser.once('error', reject);
      browser.once('exit', (code, signal) => {
        reject(new Error('Chromium exited before fixture evidence: ' + (signal ?? code)));
      });
    });
    const timeout = new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('Chromium did not render the loopback fixture in 60 seconds')), 60_000);
    });
    const observed = await Promise.race([evidence, exited, timeout]);
    if (rendererControl) {
      observed.rendererToken = await (legacyTokenObservation ?? inspectWindowsRenderer(browser, executable, profile));
    }
    if (snapshot.cssMax) {
      assert.equal(fixtureRequests, 1, 'Expected exactly one request of the CSS max fixture');
      assert.equal(evidenceRequests, 1, 'Expected exactly one nonce-bound CSS max evidence report');
    }
    return observed;
  } catch (error) {
    console.error('Loopback fixture GETs: %d; browser evidence POSTs: %d', fixtureRequests, evidenceRequests);
    if (stderr) console.error('Chromium stderr:\n' + stderr);
    throw error;
  } finally {
    clearTimeout(deadline);
    try {
      await stopBrowser(browser, executable);
    } finally {
      localPage.closeAllConnections();
      localPage.close();
      denyProxy.close();
    }
  }
}

async function smoke(packageDir, scratch, snapshot, existingHome, quickstartPath, rendererControl) {
  const { revision, catalogVersion } = snapshot;
  const host = process.platform + '-' + process.arch;
  const target = targets[host];
  assert.ok(target, 'Unsupported native smoke host: ' + host);
  assert.equal(process.env.RUNNER_ARCH, target.runnerArch, 'Runner is not the required architecture');

  for (const platform of Object.values(targets)) {
    const url = new URL('../public/manifest/' + platform.catalog + '.json', import.meta.url);
    const committed = JSON.parse(await readFile(url, 'utf8'));
    assert.ok(committed.some(entry => entry.version === catalogVersion &&
      String(entry.chromium_main_branch_position) === revision),
    'Pinned version/revision has disappeared from ' + platform.catalog + ' catalog');
  }

  const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'chvm');
  assert.match(manifest.bin?.chvm ?? '', /^(?:\.\/)?dist\/cli\.cjs$/);
  const bin = resolve(packageDir, manifest.bin.chvm);
  const chvmHome = existingHome ?? await mkdtemp(join(scratch, 'browser home with spaces-'));
  const runAt = (cwd, ...args) => execFileSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 360_000,
    env: { ...process.env, CHVM_HOME: chvmHome, NO_COLOR: '1' },
    windowsHide: true,
  });
  const run = (...args) => runAt(process.cwd(), ...args);
  assert.equal(run('--version').trim(), manifest.version);
  if (!existingHome) {
    assert.deepEqual(JSON.parse(run('ls', '--json')), { available: [], installed: {} });
    run('update');
  }
  const selected = JSON.parse(run('ls', '--json')).available.find(
    entry => String(entry.chromium_main_branch_position) === revision
  );
  assert.equal(selected?.version, catalogVersion, 'Pinned revision is missing or its catalog label changed');
  if (!existingHome) {
    console.log('Resolved catalog label ' + catalogVersion + ' to snapshot revision ' + revision + '. Downloading.');
    run('install', revision);
  }

  const installed = JSON.parse(run('ls', '--json')).installed[catalogVersion];
  assert.equal(installed?.revision, revision);
  const independentlyLocated = await realpath(join(installed.path, ...target.executable));
  // An absolute CHVM_HOME is independent of the caller's working directory.
  const executableOutput = runAt(scratch, 'which', revision);
  assert.equal(executableOutput, independentlyLocated + '\n');
  const executable = executableOutput.slice(0, -1);
  if (quickstartPath !== undefined) {
    assert.equal(quickstartPath, executable, 'The npx quickstart did not report the verified executable');
  }
  assert.deepEqual(JSON.parse(runAt(scratch, 'which', catalogVersion, '--json')), {
    schemaVersion: 1,
    provider: 'chromium-snapshot',
    versionLabel: catalogVersion,
    revision,
    executablePath: independentlyLocated,
  });
  const installations = await realpath(join(chvmHome, 'installs'));
  const fromInstall = relative(installations, executable);
  assert.ok(fromInstall && fromInstall !== '..' && !fromInstall.startsWith('..' + sep) && !isAbsolute(fromInstall),
    'Executable is not in the fresh chvm install directory');
  const executableArch = await executableArchitectures(executable);
  assert.ok(executableArch.includes(process.arch), 'Downloaded executable has no matching native slice');
  if (target.runnerArch === 'ARM64' && snapshot.macHeadless === '--headless') {
    assert.deepEqual(executableArch, ['arm64'], 'Classic Mac snapshot must have only a native ARM64 slice');
  }
  const profile = await mkdtemp(join(scratch, 'isolated-profile-'));
  console.log('Packaged CLI which returned the independently verified executable. Launching with a disposable profile and local-only fixture.');
  const asset = [target.assetPrefix, revision, target.archive].join('/');
  const observed = await observeBrowser(executable, profile, target, snapshot, rendererControl);
  const evidence = { host, packageVersion: manifest.version, revision, catalogVersion, asset,
    executableArch, observed };
  console.log(JSON.stringify(evidence, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, [
      '### Chromium native smoke: ' + host + ' / revision ' + revision,
      '- Packaged CLI: ' + manifest.version,
      '- Snapshot object: ' + asset,
      '- Catalog label: ' + catalogVersion,
      '- Browser-reported full version: ' + observed.fullVersion,
      observed.hints?.architecture && observed.hints?.bitness
        ? '- Browser-reported architecture: ' + observed.hints.architecture + '/' + observed.hints.bitness
        : '- Browser architecture hint absent; verified by the ARM64-only executable and successful native render.',
      '- Executable architectures: ' + executableArch.join(', '),
      '- Exact path from chvm which: passed',
      '- Loopback HTML/JS/layout: passed',
      '- CSS color-mix supported: ' + observed.colors.supported,
      '- Literal fallback and modern cascade: passed',
      '- Desktop engine evidence only; no TV devices were tested.',
      '',
    ].join('\n'));
  }
}

// Serialized into a CJS preload for the one published CLI install child. This
// intercepts its fetch transport rather than changing its install/extract path.
function installPinnedArchiveFetch({ revision, archive, ledger, pin }) {
  const { createHash } = require('node:crypto');
  const fs = require('node:fs');
  const assert = require('node:assert/strict');
  const record = entry => fs.appendFileSync(ledger, JSON.stringify(entry) + '\n');
  const object = 'Win_x64/' + revision + '/chrome-win.zip';
  const origin = 'https://storage.googleapis.com/chromium-browser-snapshots/';
  const source = origin + object + '?generation=' + pin.generation;
  const metadata = new URL('https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o');
  metadata.searchParams.set('delimiter', '/');
  metadata.searchParams.set('prefix', 'Win_x64/' + revision + '/');
  metadata.searchParams.set('fields', 'items(kind,mediaLink,metadata,name,size,updated),kind,prefixes,nextPageToken');

  let state = 'metadata';
  globalThis.fetch = async (input, init) => {
    if (init?.method !== undefined && init.method !== 'GET') {
      record({ kind: 'rejected' });
      throw new Error('Historical research fetch refused an unexpected method');
    }
    if (input === metadata.href && state === 'metadata') {
      state = 'archive';
      record({ kind: 'metadata' });
      return Response.json({ items: [{ name: object, mediaLink: source, size: String(pin.bytes) }] });
    }
    if (input !== source || state !== 'archive') {
      record({ kind: 'rejected' });
      throw new Error('Historical research fetch refused an unexpected request');
    }
    state = 'done';
    // Verify and serve the same private buffer, never reopening the file for
    // extraction. Bound the read even if the file changes during preflight.
    const fd = fs.openSync(archive, 'r');
    let bytes;
    try {
      const info = fs.fstatSync(fd);
      assert.ok(info.isFile());
      assert.equal(info.size, pin.bytes, 'Historical archive length mismatch');
      bytes = Buffer.alloc(pin.bytes);
      for (let offset = 0; offset < bytes.length;) {
        const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
        assert.ok(count > 0, 'Historical archive cut short while reading');
        offset += count;
      }
      assert.equal(fs.readSync(fd, Buffer.alloc(1), 0, 1, bytes.length), 0, 'Historical archive grew while reading');
    } finally {
      fs.closeSync(fd);
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.equal(sha256, pin.sha256, 'Historical archive SHA-256 mismatch');
    let offset = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (offset === bytes.length) {
          record({ kind: 'archive', generation: pin.generation, bytes: offset, sha256 });
          controller.close();
          return;
        }
        const next = Math.min(offset + 64 * 1024, bytes.length);
        controller.enqueue(bytes.subarray(offset, next));
        offset = next;
      },
    });
    return new Response(stream, { headers: { 'Content-Length': String(bytes.length) } });
  };
}

async function researchArchiveDirectory(raw) {
  assert.ok(raw && isAbsolute(raw), 'Set CHVM_RESEARCH_ARCHIVES to an absolute research archive directory');
  const runnerTemp = await realpath(process.env.RUNNER_TEMP);
  const candidate = await realpath(raw);
  const child = relative(runnerTemp, candidate);
  assert.ok(child && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child),
    'The archive directory must be confined to the disposable runner temp');
  assert.ok((await lstat(candidate)).isDirectory());
  return candidate;
}

async function installResearchArchive(bin, chvmHome, scratch, archives, revision) {
  const pin = cssMaxArchivePins[revision];
  assert.ok(pin, 'Unknown pinned historical archive');
  const archive = join(archives, revision + '.zip');
  assert.ok((await lstat(archive)).isFile(), 'Expected a direct research archive file');
  assert.equal(relative(archive, await realpath(archive)), '', 'Research archive resolved elsewhere');
  const preload = join(scratch, 'archive-' + revision + '.cjs');
  const ledger = join(scratch, 'archive-' + revision + '.jsonl');
  const config = { revision, archive, ledger, pin };
  await writeFile(preload, '(' + installPinnedArchiveFetch.toString() + ')(' + JSON.stringify(config) + ');\n', { flag: 'wx' });
  await writeFile(ledger, '', { flag: 'wx' });
  execFileSync(process.execPath, ['--require', preload, bin, 'install', revision], {
    encoding: 'utf8', timeout: 360_000, windowsHide: true,
    env: { ...process.env, NODE_OPTIONS: '', CHVM_HOME: chvmHome, NO_COLOR: '1' },
  });
  const parsed = (await readFile(ledger, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(parsed, [{ kind: 'metadata' }, { kind: 'archive', ...pin }],
    'Expected exactly one authorized metadata and complete archive response');
  return pin;
}

async function researchWindowsCssMax(packageDir, scratch) {
  const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'chvm');
  assert.match(manifest.bin?.chvm ?? '', /^(?:\.\/)?dist\/cli\.cjs$/);
  const bin = resolve(packageDir, manifest.bin.chvm);
  const chvmHome = await mkdtemp(join(scratch, 'research browser home with spaces-'));
  const archives = await researchArchiveDirectory(process.env.CHVM_RESEARCH_ARCHIVES);
  assert.equal(manifest.version, '1.8.7', 'Expected the exact draft package base version');
  const runAt = (cwd, ...args) => execFileSync(process.execPath, [bin, ...args], {
    cwd, encoding: 'utf8', timeout: 360_000, windowsHide: true,
    env: { ...process.env, NODE_OPTIONS: '', CHVM_HOME: chvmHome, NO_COLOR: '1' },
  });
  const run = (...args) => runAt(process.cwd(), ...args);
  assert.equal(run('--version').trim(), manifest.version);
  assert.deepEqual(JSON.parse(run('ls', '--json')), { available: [], installed: {} });
  const catalog = cssMaxResearchSnapshots.map(({ revision }) => ({
    version: '', chromium_main_branch_position: Number(revision),
  }));
  await writeFile(join(chvmHome, 'available.json'), JSON.stringify(catalog), { flag: 'wx' });
  assert.deepEqual(JSON.parse(run('ls', '--json')), { available: catalog, installed: {} });
  const evidence = [];
  for (const snapshot of cssMaxResearchSnapshots) {
    const { revision } = snapshot;
    // Deliberately no update, fallback, or caught error in this loop. Even
    // installation of the legacy guest waits for all stock control evidence.
    if (snapshot.legacyUserAgent) {
      const pilotHome = await mkdtemp(join(scratch, 'actual pilot empty home-'));
      const output = run('research', 'install', revision, '--directory', pilotHome, '--local-test-only').trim();
      const installation = join(pilotHome, 'chromium-' + revision);
      const expected = await realpath(join(installation, 'chrome-win', 'chrome.exe'));
      assert.equal(relative(expected, output), '');
      const located = runAt(scratch, 'research', 'which', revision, '--directory', pilotHome).trim();
      assert.equal(relative(expected, located), '');
      const receipt = JSON.parse(await readFile(join(installation, 'historical-research-receipt.json'), 'utf8'));
      assert.equal(receipt.kind, 'isolated-historical-research');
      assert.equal(receipt.revision, revision);
      const archiveEvidence = { generation: receipt.generation, bytes: receipt.bytes, sha256: receipt.sha256 };
      assert.deepEqual(archiveEvidence, cssMaxArchivePins[revision]);
      assert.deepEqual(await executableArchitectures(expected), ['x64']);
      assert.deepEqual(Object.keys(JSON.parse(run('ls', '--json')).installed), ['1048383'],
        'Ordinary state must contain only the previously verified control');
      const profile = await mkdtemp(join(scratch, 'verified pilot local profile-'));
      const observed = await observeBrowser(expected, profile, targets['win32-x64'], snapshot, true);
      evidence.push({
        host: 'win32-x64', packageVersion: manifest.version, revision,
        artifactKind: 'unreleased-actual-pilot', executableArch: ['x64'], archiveEvidence, observed,
      });
      continue;
    }
    const archiveEvidence = await installResearchArchive(bin, chvmHome, scratch, archives, revision);
    const installed = JSON.parse(run('ls', '--json'));
    assert.deepEqual(installed.available, catalog, 'Scratch catalog unexpectedly changed');
    assert.deepEqual(Object.keys(installed.installed).sort(), [...evidence.map(row => row.revision), revision].sort());
    const receipt = installed.installed[revision];
    const absoluteHome = await realpath(chvmHome);
    const directDirectory = join(absoluteHome, 'installs', revision);
    assert.equal(receipt?.revision, revision);
    assert.ok(isAbsolute(receipt.path), 'Expected an absolute numeric receipt path');
    assert.equal(relative(directDirectory, receipt.path), '', 'Receipt is not for its exact managed child');
    assert.equal(relative(directDirectory, await realpath(directDirectory)), '', 'Managed installation resolved elsewhere');
    const path = join(directDirectory, 'chrome.exe');
    const executable = await realpath(path);
    assert.equal(relative(path, executable), '', 'Managed executable resolved elsewhere');
    assert.equal(runAt(scratch, 'which', revision), executable + '\n');
    assert.deepEqual(JSON.parse(runAt(scratch, 'which', revision, '--json')), {
      schemaVersion: 1, provider: 'chromium-snapshot', versionLabel: revision, revision, executablePath: executable,
    });
    assert.deepEqual(await executableArchitectures(executable), ['x64']);
    const profile = await mkdtemp(join(scratch, 'research isolated-profile-'));
    const observed = await observeBrowser(executable, profile, targets['win32-x64'], snapshot, true);
    evidence.push({
      host: 'win32-x64', packageVersion: manifest.version, revision,
      asset: 'Win_x64/' + revision + '/chrome-win.zip', executableArch: ['x64'],
      archiveEvidence, observed,
    });
  }
  console.log(JSON.stringify({ research: 'css-max-pilot-runtime', evidence }, null, 2));
}

const [packageDir, requested, existingHome, quickstartPath] = process.argv.slice(2);
const rendererControl = requested === '--windows-renderer-control';
const cssMaxResearch = requested === '--windows-pilot-runtime';
const revision = rendererControl ? '1048383' : requested;
assert.ok(packageDir, 'Pass the path of the packed-and-installed chvm package');
if (rendererControl) {
  assert.equal(process.argv.length, 4, 'The Windows renderer control requires only an installed package path');
  assert.equal(process.platform + '-' + process.arch, 'win32-x64', 'The renderer control is Windows x64 only');
}
if (cssMaxResearch) {
  assert.equal(process.argv.length, 4, 'The Windows CSS max research requires only an installed package path');
  assert.equal(process.platform + '-' + process.arch, 'win32-x64', 'The CSS max research is Windows x64 only');
  assert.equal(process.env.RUNNER_ARCH, 'X64', 'Expected the required runner architecture');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted', 'Expected the disposable GitHub-hosted runner');
  assert.ok(process.env.RUNNER_TEMP && isAbsolute(process.env.RUNNER_TEMP), 'Expected an absolute runner temp directory');
}
assert.ok(rendererControl || cssMaxResearch || process.argv.length === 3 || process.argv.length === 6,
  'Pass either the package path or the package path, exact revision, installed home and observed npx path');
if (existingHome !== undefined) {
  assert.ok(isAbsolute(existingHome), 'The quickstart home must be absolute');
  assert.ok(isAbsolute(quickstartPath), 'The npx quickstart must report an absolute executable');
}
const selectedSnapshots = cssMaxResearch || revision === undefined ? snapshots : snapshots.filter(snapshot => snapshot.revision === revision);
assert.ok(selectedSnapshots.length, 'Unknown pinned native smoke revision');
// The GitHub runner's temporary directory avoids the Windows user-profile Temp ACL.
const scratch = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'chvm-native-'));
try {
  if (cssMaxResearch) {
    await researchWindowsCssMax(packageDir, scratch);
  } else {
    const failures = [];
    for (const snapshot of selectedSnapshots) {
      try {
        await smoke(packageDir, scratch, snapshot, existingHome, quickstartPath, rendererControl);
      } catch (error) {
        console.error('Snapshot ' + snapshot.revision + ' failed:', error);
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Native Chromium checks failed');
  }
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}
