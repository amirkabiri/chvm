import http from 'node:http';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

// The workflow unpacks the two pinned Yarn release packages before running
// this inert loopback fixture. npm and pnpm are the installed runner tools.
const tools = process.env.UPGRADE_TOOLING_DIR;
if (!tools || !path.isAbsolute(tools))
  throw new Error('Provide an absolute UPGRADE_TOOLING_DIR');
const win = process.platform === 'win32';
const extension = win ? '.cmd' : '';
// pnpm 10 itself can refuse an existing global virtual store if setup gives
// it a directory alias. Use the real directory for manager configuration;
// below, an npm shim still tests actual invocation through a directory alias.
const root = await fs.mkdtemp(
  path.join(await fs.realpath(os.tmpdir()), 'chvm-upgrade-matrix-')
);
const cliBundle = fileURLToPath(new URL('../dist/cli.cjs', import.meta.url));
const compiled = await fs.readFile(cliBundle);
const outsider = path.join(root, 'outside');
await fs.mkdir(outsider);
await fs.writeFile(
  path.join(outsider, 'package.json'),
  '{"name":"outside","packageManager":"npm@1.2.3"}\n'
);
const logs = [];
const marker = path.join(root, 'script-ran');
const base = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !/^(?:npm_|pnpm_|yarn_|corepack_|github_|actions_|ssh_|node_auth_token|node_options|https?_proxy|all_proxy|no_proxy)/i.test(
        key
      )
  )
);
const findCommand = async (command, env) => {
  if (!win || path.isAbsolute(command)) return command;
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    for (const suffix of ['.exe', '.cmd']) {
      const file = path.join(dir, command + suffix);
      try {
        await fs.access(file);
        return file;
      } catch {}
    }
  }
  return command;
};

async function exec(command, args, cwd, env) {
  const resolved = await findCommand(command, env);
  return new Promise(resolve => {
    let binary = resolved;
    let cmdArgs = args;
    let verbatim = false;
    if (win && resolved.toLowerCase().endsWith('.cmd')) {
      // This native fixture tests real Windows shims. Production chvm uses
      // known JS/exe package-manager entries, not cmd.exe.
      if (
        /[&^%!<>|"\r\n]/.test(resolved) ||
        args.some(arg => /[&^%!<>|"\r\n]/.test(arg))
      ) {
        throw new Error(
          'Unusable command path or arguments for native fixture'
        );
      }
      binary = path.join(
        env.SystemRoot ?? 'C:\\Windows',
        'System32',
        'cmd.exe'
      );
      cmdArgs = [
        '/d',
        '/s',
        '/c',
        '"' +
          ['"' + resolved + '"', ...args.map(arg => '"' + arg + '"')].join(
            ' '
          ) +
          '"',
      ];
      verbatim = true;
    }
    const x = spawn(binary, cmdArgs, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
      windowsVerbatimArguments: verbatim,
      shell: false,
    });
    let out = '',
      err = '';
    x.stdout.on('data', chunk => (out += chunk));
    x.stderr.on('data', chunk => (err += chunk));
    x.on('error', error => resolve({ status: -1, out, err: String(error) }));
    x.on('close', status => resolve({ status, out, err }));
  });
}

const reported = await exec(
  process.execPath,
  [cliBundle, '--version'],
  outsider,
  base
);
assert.equal(reported.status, 0, reported.err);
const previousVersion = reported.out.trim();
assert.match(previousVersion, /^\d+\.\d+\.\d+$/);
const [major, minor, patch] = previousVersion.split('.').map(Number);
const nextVersion = [major, minor, patch + 1].join('.');
const packHome = path.join(root, 'pack-home');
await fs.mkdir(packHome);

const tgs = {};
for (const version of [previousVersion, nextVersion]) {
  const dir = path.join(root, version);
  await fs.mkdir(path.join(dir, 'dist'), { recursive: true });
  await fs.writeFile(
    path.join(dir, 'dist', 'cli.cjs'),
    version === previousVersion
      ? compiled
      : Buffer.from(
          '#!/usr/bin/env node\nconsole.log(' +
            JSON.stringify(nextVersion) +
            ')\n'
        )
  );
  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'chvm',
      version,
      bin: { chvm: './dist/cli.cjs' },
      ...(version === nextVersion
        ? { scripts: { postinstall: 'node write-marker.cjs' } }
        : {}),
    })
  );
  await fs.writeFile(
    path.join(dir, 'write-marker.cjs'),
    'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ',"bad")'
  );
  const r = await exec('npm', ['pack', '--ignore-scripts', '--json'], dir, {
    ...base,
    HOME: packHome,
    ...(win
      ? { USERPROFILE: packHome, LOCALAPPDATA: packHome, APPDATA: packHome }
      : {}),
    npm_config_update_notifier: 'false',
    npm_config_userconfig: path.join(packHome, '.npmrc'),
    npm_config_cache: path.join(root, 'pack-cache'),
  });
  assert.equal(r.status, 0, r.err);
  tgs[version] = await fs.readFile(path.join(dir, 'chvm-' + version + '.tgz'));
}
const specs = {};
const s = http.createServer((req, res) => {
  logs.push([req.method, req.url]);
  if (req.url === '/chvm') {
    res.setHeader('content-type', 'application/json');
    return res.end(
      JSON.stringify({
        name: 'chvm',
        'dist-tags': { latest: nextVersion },
        versions: specs,
        time: {
          [previousVersion]: '2025-01-01T00:00:00Z',
          [nextVersion]: '2025-02-01T00:00:00Z',
        },
      })
    );
  }
  const v = /^\/chvm\/-\/chvm-(\d+\.\d+\.\d+)\.tgz$/.exec(req.url)?.[1];
  if (v && tgs[v]) {
    res.setHeader('content-type', 'application/octet-stream');
    return res.end(tgs[v]);
  }
  res.statusCode = 404;
  res.end('not found');
});
await new Promise(r => s.listen(0, '127.0.0.1', r));
const registry = 'http://127.0.0.1:' + s.address().port;
for (const [version, bytes] of Object.entries(tgs)) {
  specs[version] = {
    name: 'chvm',
    version,
    bin: { chvm: './dist/cli.cjs' },
    dist: {
      tarball: registry + '/chvm/-/chvm-' + version + '.tgz',
      integrity:
        'sha512-' + crypto.createHash('sha512').update(bytes).digest('base64'),
      shasum: crypto.createHash('sha1').update(bytes).digest('hex'),
    },
  };
}
for (const [manager, scope] of [
  ['npm', 'local'],
  ['npm', 'global'],
  ['pnpm', 'local'],
  ['pnpm', 'global'],
  ['yarn1', 'local'],
  ['yarn1', 'global'],
  ['yarn4', 'local'],
]) {
  const dir = path.join(root, manager + '-' + scope),
    home = path.join(dir, 'home'),
    project = path.join(dir, 'project');
  const bin = path.join(dir, 'bin'),
    pnpmHome = path.join(dir, 'pn-home'),
    np = path.join(dir, 'np-prefix');
  await Promise.all(
    [home, project, bin, path.join(pnpmHome, 'bin')].map(x =>
      fs.mkdir(x, { recursive: true })
    )
  );
  await fs.writeFile(
    path.join(project, 'package.json'),
    '{"name":"upgrade-test","private":true,"version":"1.0.0"}\n'
  );

  if (manager.startsWith('yarn') && win) {
    const placement =
      manager === 'yarn1'
        ? path.join(bin, 'node_modules', 'yarn')
        : path.join(bin, 'node_modules', '@yarnpkg', 'cli-dist');
    await fs.mkdir(path.dirname(placement), { recursive: true });
    await fs.symlink(path.join(tools, manager), placement, 'junction');
    const js = path.relative(bin, path.join(placement, 'bin', 'yarn.js'));
    await fs.writeFile(
      path.join(bin, 'yarn.cmd'),
      '@echo off\r\nnode "%~dp0' + js + '" %*\r\n'
    );
  } else if (manager.startsWith('yarn')) {
    await fs.symlink(
      path.join(tools, manager, 'bin/yarn.js'),
      path.join(bin, 'yarn')
    );
  }

  if (manager === 'yarn4')
    await fs.writeFile(
      path.join(project, '.yarnrc.yml'),
      'nodeLinker: node-modules\n'
    );
  const env = {
    ...base,
    HOME: home,
    ...(win ? { USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home } : {}),
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    XDG_DATA_HOME: path.join(home, 'data'),
    PNPM_HOME: pnpmHome,
    pnpm_config_registry: registry,
    pnpm_config_fetch_retries: '0',
    ...(manager === 'yarn1' ? { YARN_REGISTRY: registry } : {}),
    ...(manager === 'yarn4'
      ? {
          YARN_NPM_REGISTRY_SERVER: registry,
          YARN_UNSAFE_HTTP_WHITELIST: '127.0.0.1',
        }
      : {}),
    npm_config_registry: registry,
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_cache: path.join(home, 'npm-cache'),
    npm_config_userconfig: path.join(home, '.npmrc'),
    CHVM_HOME: path.join(dir, 'browser-home'),
    NO_PROXY: '127.0.0.1',
    PATH: [
      bin,
      path.join(pnpmHome, 'bin'),
      pnpmHome,
      np,
      path.join(np, 'bin'),
      base.PATH ?? base.Path,
    ].join(path.delimiter),
  };
  if (manager === 'npm' && scope === 'global') env.npm_config_prefix = np;
  if (manager === 'yarn1' && scope === 'global') env.PREFIX = dir;
  const name = manager.startsWith('yarn') ? 'yarn' : manager;
  const installArgs =
    manager === 'npm'
      ? [
          'install',
          '--ignore-scripts',
          ...(scope === 'global' ? ['-g'] : ['--save-dev', '--save-prefix=~']),
          'chvm@' + previousVersion,
        ]
      : manager === 'pnpm'
        ? [
            'add',
            '--ignore-scripts',
            ...(scope === 'global' ? ['-g'] : ['-D', '--config.save-prefix=~']),
            'chvm@' + previousVersion,
          ]
        : manager === 'yarn1'
          ? [
              ...(scope === 'global'
                ? ['global', 'add']
                : ['add', '--dev', '--tilde']),
              '--registry',
              registry,
              '--ignore-scripts',
              '--non-interactive',
              'chvm@' + previousVersion,
            ]
          : [
              'add',
              '--mode=skip-build',
              '--dev',
              '--tilde',
              'chvm@' + previousVersion,
            ];
  if (manager === 'yarn1') {
    await fs.writeFile(
      path.join(home, '.yarnrc'),
      'registry "' + registry + '"\n'
    );
  }
  const cwd = scope === 'global' ? dir : project;
  const managerInfo = await exec(name, ['--version'], cwd, env);
  assert.equal(managerInfo.status, 0, managerInfo.err);
  assert.match(managerInfo.out.trim(), /^\d+\.\d+\.\d+$/);
  const r = await exec(name, installArgs, cwd, env);
  assert.equal(r.status, 0, manager + ' ' + scope + ' setup: ' + r.err);

  let cli =
    scope === 'local'
      ? path.join(project, 'node_modules', '.bin', 'chvm' + extension)
      : manager === 'npm'
        ? path.join(np, ...(win ? [] : ['bin']), 'chvm' + extension)
        : manager === 'pnpm'
          ? path.join(pnpmHome, 'bin', 'chvm' + extension)
          : path.join(dir, 'bin', 'chvm' + extension);
  if (manager === 'pnpm' && scope === 'global') {
    try {
      await fs.access(cli);
    } catch {
      cli = path.join(pnpmHome, 'chvm' + extension);
    }
  }

  const aliasedInvocation = manager === 'npm' && scope === 'local' && !win;
  if (aliasedInvocation) {
    const alias = path.join(dir, 'project-alias');
    await fs.symlink(project, alias, 'dir');
    cli = path.join(alias, 'node_modules', '.bin', 'chvm');
  }

  const old = await exec(cli, ['--version'], outsider, env);
  const trace = path.join(dir, 'origin-trace');
  const preload = path.join(dir, 'origin-trace.cjs');
  const result = await exec(cli, ['upgrade'], outsider, env);
  if (
    result.status !== 0 &&
    result.err.includes('Cannot prove which package manager')
  ) {
    // Test-only proof. Record only fixture-relative paths or redacted values,
    // never manager environment/config values or process diagnostics.
    const source = `
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = ${JSON.stringify(root)};
const realRoot = fs.realpathSync(root);
const trace = ${JSON.stringify(trace)};
const entry = process.argv[1];
const spawn = cp.spawnSync;
const fixturePath = value => {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return '<not a path>';
  const parts = [root, realRoot].map(folder => path.relative(folder, value));
  return parts.find(rel => !rel.startsWith('..') && !path.isAbsolute(rel)) ?? '<outside fixture>';
};
const report = value => fs.appendFileSync(trace, JSON.stringify(value) + String.fromCharCode(10));
if (entry && ['cli.cjs', 'chvm'].includes(path.basename(entry))) {
  const canonicalEntry = fs.realpathSync(entry);
  const invokedDirectory = path.dirname(entry);
  report({ entry: fixturePath(entry), realEntry: fixturePath(canonicalEntry),
    directoryAliased: invokedDirectory !== fs.realpathSync(invokedDirectory),
    fixtureRootAliased: root !== realRoot });
  cp.spawnSync = (file, args, options) => {
    const out = spawn(file, args, options);
    const version = args.includes('--version');
    const location = args.includes('root') || args.includes('dir');
    report({ bin: path.basename(file), entry: path.basename(args[0] || ''),
      version, location, status: out.status, error: out.error?.code,
      ...(location ? { reported: fixturePath(out.stdout?.trim()) } : {}) });
    return out;
  };
}
`;
    // Validate the generated module before asking a native child to load it.
    new Function(source);
    await fs.writeFile(preload, source);
    await exec(cli, ['upgrade'], outsider, {
      ...env,
      NODE_OPTIONS: '--require "' + preload.replaceAll('\\', '/') + '"',
    });
    const record = await fs
      .readFile(trace, 'utf8')
      .catch(() => '<no origin trace>');
    console.log('Native fixture origin:', manager, scope, record);
  }
  const now = await exec(cli, ['--version'], outsider, env);
  const manifest =
    scope === 'local'
      ? JSON.parse(
          await fs.readFile(path.join(project, 'package.json'), 'utf8')
        )
      : null;
  assert.equal(old.status, 0, old.err);
  assert.equal(old.out.trim(), previousVersion);
  assert.equal(result.status, 0, manager + ' ' + scope + ': ' + result.err);
  assert.equal(now.status, 0, now.err);
  assert.match(result.out, new RegExp('[(]' + name + ', ' + scope + '[)]'));
  assert.equal(now.out.trim(), nextVersion);
  if (scope === 'local') {
    assert.equal(typeof manifest.devDependencies?.chvm, 'string');
    assert.equal(
      manifest.devDependencies.chvm.replace(/^[~^]/, ''),
      nextVersion
    );
    assert.equal(manifest.dependencies?.chvm, undefined);
  }
  await assert.rejects(fs.access(env.CHVM_HOME));
  await assert.rejects(
    fs.access(marker),
    undefined,
    'lifecycle marker: ' + manager + ' ' + scope
  );
  console.log(
    'Verified',
    manager,
    scope,
    managerInfo.out.trim(),
    process.platform,
    aliasedInvocation
      ? 'through an aliased directory;'
      : 'through the installed shim;',
    'lifecycle marker absent.'
  );
}
await assert.rejects(fs.access(marker));
await new Promise(r => s.close(r));
console.log(
  'loopback requests',
  logs.length,
  'fixture cases for',
  process.platform
);
await fs.rm(root, { recursive: true, force: true });
