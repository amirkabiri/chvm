import assert from 'node:assert/strict';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  cp,
  mkdtemp,
  readFile,
  mkdir,
  rm,
  writeFile,
  readdir,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const target = { 'linux/x64': 'linux_x64', 'darwin/arm64': 'mac_arm' }[
  `${process.platform}/${process.arch}`
];
assert.ok(target, 'Requires Linux x64 or Apple Silicon macOS.');
const tree = fileURLToPath(new URL('../../../', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixture.cjs', import.meta.url));
const preload = fileURLToPath(new URL('./preload.cjs', import.meta.url));
assert.equal(
  process.version,
  'v' + (await readFile(join(tree, '.node-version'), 'utf8')).trim(),
  'Use the pinned build Node; the mocked fetch contract depends on this runtime.'
);
const cli = 'src/cli.ts';
const pkg = 'package.json';
const example = JSON.stringify([
  {
    version: '138.0.7204.0',
    channel: 'Stable',
    chromium_main_branch_position: 1465706,
  },
]);

const original = await readFile(join(tree, cli), 'utf8');
const originalPkg = await readFile(join(tree, pkg), 'utf8');
const importAnchor = "import { getChvmHome } from './lib/storage.js';";
const updateAnchor = 'registerUpdateCommand(program, async result => {\n';
const failureAnchor = '  if (report) await report;\n  // Preserve update';
for (const anchor of [importAnchor, updateAnchor, failureAnchor]) {
  assert.equal(
    original.split(anchor).length,
    2,
    'The exact completion boundary changed.'
  );
}
const privateSource = original
  .replace(
    importAnchor,
    `${importAnchor}\nimport fixture from '../scripts/research/mac-update-lifetime/fixture.cjs';`
  )
  .replace(
    updateAnchor + '  if (result.ok) return;',
    updateAnchor + '  if (result.ok) { await fixture.complete(0); return; }'
  )
  .replace(
    failureAnchor,
    '  if (report) await report;\n  await fixture.complete(1);\n  // Preserve update'
  );
assert.equal(privateSource.split('fixture.complete(').length, 3);

function probe(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function poll(check, title) {
  const deadline = Date.now() + 6500;
  do {
    const value = await check();
    if (value) return value;
    await sleep(15);
  } while (Date.now() < deadline);
  assert.fail(title);
}
async function optional(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function run(
  root,
  shim,
  label,
  { mode, status = 0, signal, observe = false }
) {
  const home = join(root, label);
  await mkdir(home);
  const cache = join(home, `available.${target}.json`);
  await writeFile(cache, example);
  const lock = join(home, 'chvm.lock.lock');
  await mkdir(lock);
  await writeFile(join(lock, 'owner'), 'existing synthetic lock');

  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(node_options|node_use_env_proxy|force_color|no_color|http_proxy|https_proxy|all_proxy|no_proxy|chvm_|fixture_|npm_config_)/i.test(
          key
        )
    )
  );
  const child = spawn(shim, status ? ['update', '--force'] : ['update'], {
    cwd: home,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...clean,
      NODE_OPTIONS: `--require=${JSON.stringify(preload)}`,
      CHVM_HOME: home,
      CHVM_DISABLE_UPDATE_CHECK: '1',
      CHVM_ERROR_REPORTING: '0',
      NO_COLOR: '1',
      FIXTURE_ROLE: 'parent',
      FIXTURE_SCRIPT: fixtures,
      FIXTURE_MODE: mode,
      FIXTURE_TARGET: target,
      FIXTURE_HOME: home,
      FIXTURE_OBSERVE: observe ? '1' : '0',
    },
  });
  const outputs = ['', ''];
  child.stdout.on('data', data => {
    outputs[0] += data;
  });
  child.stderr.on('data', data => {
    outputs[1] += data;
  });
  const closed = once(child, 'close');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 8500);
  const helperPath = join(home, 'child.pid');
  let helperPid;
  try {
    if (signal) {
      const ready = await poll(
        () => optional(join(home, 'ready')),
        `${label} never reached completion`
      );
      assert.equal(
        Number(ready),
        child.pid,
        'Signal must reach the actual npm-installed CLI, not a shim process.'
      );
      if (mode === 'stall') {
        helperPid = Number(
          await poll(() => optional(helperPath), 'Helper never started')
        );
        assert.ok(probe(helperPid));
        assert.equal(await optional(join(home, 'row')), null);
      }
      assert.ok(child.kill(signal));
    }
    const result = await closed;
    assert.deepEqual(
      result,
      signal
        ? observe
          ? [signal === 'SIGINT' ? 130 : 143, null]
          : [null, signal]
        : [status, null],
      label
    );
    const helper = await optional(helperPath);
    const expectedWriter = ['write', 'stall', 'deadline'].includes(mode);
    assert.equal(helper !== null, expectedWriter, label);
    if (helper !== null) {
      helperPid = Number(helper);
      // A clean parent joins on close, so it must have reaped the normal helper.
      // Interrupted parents leave a kernel-reparented process; require the
      // helper's own EOF receipt instead of asserting the init's reaping time.
      if (mode === 'write' || mode === 'deadline') {
        assert.equal(probe(helperPid), false);
        assert.equal(
          await optional(join(home, 'child.done')),
          mode === 'write' ? 'normal' : 'deadline'
        );
      } else {
        assert.equal(
          await poll(
            () => optional(join(home, 'child.done')),
            'Helper ignored parent EOF'
          ),
          'eof'
        );
        await poll(() => {
          if (!probe(helperPid)) return true;
          const state = spawnSync(
            'ps',
            ['-p', String(helperPid), '-o', 'stat='],
            { encoding: 'utf8', timeout: 1000 }
          );
          assert.ifError(state.error);
          return state.status === 0 && /^Z/.test(state.stdout.trim());
        }, 'Helper remained live after parent EOF');
      }
    }
    const expectedRow =
      mode === 'write' ? JSON.stringify({ command: 'update', status }) : null;
    assert.equal(await optional(join(home, 'row')), expectedRow, label);
    assert.equal(await optional(join(home, 'row.tmp')), null, label);
    assert.equal(
      await optional(join(home, 'observed')),
      observe ? signal + '\n' : null,
      label
    );
    assert.equal(await optional(join(home, 'unexpected-network')), null);
    assert.equal(
      await optional(join(lock, 'owner')),
      'existing synthetic lock'
    );
    assert.deepEqual(await readdir(lock), ['owner']);
    assert.equal(await optional(cache), example);
    assert.equal(
      (await readdir(home)).some(name => name.startsWith('.manifest-')),
      false
    );
    return outputs;
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    await closed.catch(() => {});
    // Never signal an orphan PID: it may have been reassigned. The bounded
    // child has its own exit timer even when an assertion fails.
  }
}

const scratch = await mkdtemp(join(tmpdir(), 'chvm-update-lifetime-'));
try {
  const config = join(scratch, 'npmrc');
  await writeFile(config, '');
  const npmEnv = {
    ...process.env,
    npm_config_userconfig: config,
    npm_config_cache: join(scratch, 'npm-cache'),
  };
  const source = join(scratch, 'private fixture source');
  for (const file of [
    'src',
    'scripts/stage-mac-arm-historical-archive.py',
    'scripts/research/mac-update-lifetime/fixture.cjs',
    'README.md',
    'CHANGELOG.md',
    'tsconfig.json',
    'tsup.config.ts',
  ]) {
    await cp(join(tree, file), join(source, file), { recursive: true });
  }
  await symlink(
    join(tree, 'node_modules'),
    join(source, 'node_modules'),
    'dir'
  );
  await writeFile(join(source, cli), privateSource);
  // The packed fixture is deliberately private, with no publisher in this workflow.
  await writeFile(
    join(source, pkg),
    JSON.stringify(
      {
        ...JSON.parse(originalPkg),
        name: 'chvm-update-lifetime-fixture',
        private: true,
      },
      null,
      2
    ) + '\n'
  );
  execFileSync('pnpm', ['build'], {
    cwd: source,
    stdio: 'inherit',
    timeout: 45_000,
  });
  const [meta] = JSON.parse(
    execFileSync(
      'npm',
      [
        'pack',
        '--offline',
        '--ignore-scripts',
        '--json',
        '--pack-destination',
        scratch,
      ],
      { cwd: source, env: npmEnv, encoding: 'utf8', timeout: 45_000 }
    )
  );
  const consumer = join(scratch, 'consumer with spaces');
  await mkdir(consumer);
  await writeFile(join(consumer, 'package.json'), '{"private":true}');
  execFileSync(
    'npm',
    [
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-save',
      '--no-package-lock',
      join(scratch, meta.filename),
    ],
    { cwd: consumer, env: npmEnv, timeout: 45_000 }
  );
  const shim = resolve(consumer, 'node_modules/.bin/chvm');
  for (const status of [0, 1]) {
    const baseline = await run(scratch, shim, `plain-${status}`, {
      status,
      mode: 'off',
    });
    assert.deepEqual(
      baseline,
      status
        ? [
            '',
            '- Fetching available Chromium versions...\n✖ Failed to update: HTTP 503\nError: HTTP 503\n',
          ]
        : ['Using cached list (1 versions). Use --force to refresh.\n', '']
    );
    for (const mode of ['write', 'deadline']) {
      assert.deepEqual(
        await run(scratch, shim, `${mode}-${status}`, { status, mode }),
        baseline
      );
    }
    for (const signal of ['SIGINT', 'SIGTERM']) {
      for (const observe of [false, true]) {
        const label = `${status}-${signal}-${observe}`;
        const common = { signal, observe, status };
        const before = await run(scratch, shim, `control-${label}`, {
          ...common,
          mode: 'park',
        });
        const after = await run(scratch, shim, `with-child-${label}`, {
          ...common,
          mode: 'stall',
        });
        assert.deepEqual(after, before, label);
        assert.deepEqual(after, baseline, label);
      }
    }
  }
  console.log(
    'PASS: 22 installed-shim completion and interruption cases; no network or signal replay.'
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
