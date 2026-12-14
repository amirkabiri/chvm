import { spawnSync } from 'node:child_process';
import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { isTemporaryPackageRunnerPath } from './package-runner-path.js';

type Manager = 'npm' | 'pnpm' | 'yarn';
type Group = 'dependencies' | 'devDependencies';
type Range = '' | '^' | '~';
type RecordValue = Record<string, unknown>;
type ManagerRunner = (
  args: readonly string[],
  cwd: string
) => string | undefined;

interface RunningCopy {
  entry: string;
  invoked: string;
  invokedPackage: string;
  packagePath: string;
  version: string;
}
interface LocalOwner {
  cwd: string;
  manager: Manager;
  group: Group;
  range: Range;
  declaredVersion?: string;
}
interface Target {
  manager: Manager;
  cwd: string;
  global: boolean;
  run: ManagerRunner;
  managerVersion: string;
  installedVersion: () => string | undefined;
  owner?: LocalOwner;
}

const managers: readonly Manager[] = ['npm', 'pnpm', 'yarn'];
const stableVersion =
  /^(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})$/;
const basicRange = /^([~^]?)((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const zonedPolicyDate =
  /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const isoPolicyDateOnly = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}$/;
const pnpmAgeBlock = 'pnpm’s minimum release-age policy blocks the latest chvm.';
const pnpmAgeRefusal = pnpmAgeBlock + ' Try again when the release is eligible.';
const refusal =
  'Cannot prove which package manager and install owns this chvm. Use the original package manager to upgrade it in the original scope.';

function object(value: unknown): RecordValue | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;
}
function json(text: string | undefined): unknown {
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}
function readJson(path: string): RecordValue | undefined {
  try {
    return object(json(readFileSync(path, 'utf8')));
  } catch {
    return undefined;
  }
}
function existing(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
function isLinked(path: string): boolean | undefined {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return undefined;
  }
}
function real(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}
// Resolve the directory for containment without following the final shim or package link.
function throughPhysicalParent(path: string): string | undefined {
  const parent = real(dirname(path));
  return parent && join(parent, basename(path));
}
function same(a: string, b: string): boolean {
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}
function inside(parent: string, child: string): boolean {
  const part = relative(parent, child);
  return Boolean(
    part && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part)
  );
}
function parents(from: string): string[] {
  const out: string[] = [];
  for (
    let path = from;
    !out.includes(path) && out.length < 40;
    path = dirname(path)
  ) {
    out.push(path);
  }
  return out;
}
function readVersion(root: string): string | undefined {
  const manifest = readJson(join(root, 'package.json'));
  const bin = object(manifest?.bin)?.chvm;
  const version = manifest?.version;
  return manifest?.name === 'chvm' &&
    (bin === './dist/cli.cjs' || bin === 'dist/cli.cjs') &&
    typeof version === 'string' &&
    stableVersion.test(version) &&
    real(join(root, 'dist', 'cli.cjs')) !== undefined
    ? version
    : undefined;
}

function readRunningCopy(argv: string | undefined): RunningCopy {
  const lexical = argv && resolve(argv);
  const entry = lexical && real(lexical);
  if (
    !lexical ||
    !entry ||
    basename(entry) !== 'cli.cjs' ||
    basename(dirname(entry)) !== 'dist'
  ) {
    throw new Error(refusal);
  }
  const packagePath = dirname(dirname(entry));
  const version = readVersion(packagePath);
  const throughPackage =
    basename(lexical) === 'cli.cjs' && basename(dirname(lexical)) === 'dist';
  // A pnpm shim can point into the install's node_modules/chvm symlink.
  // Canonicalize the owning node_modules path, never the package link itself.
  const invokedPackage = throughPackage
    ? throughPhysicalParent(dirname(dirname(lexical)))
    : packagePath;
  const invoked = throughPackage
    ? invokedPackage && join(invokedPackage, 'dist', 'cli.cjs')
    : throughPhysicalParent(lexical);
  if (!invokedPackage || !invoked) throw new Error(refusal);
  const segments = [packagePath, invoked, lexical].flatMap(path =>
    path.split(/[\\/]/)
  );
  if (
    !version ||
    basename(packagePath) !== 'chvm' ||
    !segments.includes('node_modules') ||
    isTemporaryPackageRunnerPath(packagePath, invoked, lexical)
  ) {
    throw new Error(refusal);
  }
  return { entry, invoked, invokedPackage, packagePath, version };
}

function ownsCopy(root: string, copy: RunningCopy): boolean {
  const path = real(join(root, 'node_modules', 'chvm'));
  return path !== undefined && same(path, copy.packagePath);
}

function localOwner(copy: RunningCopy): LocalOwner | undefined {
  // Consider only paths related to the actual running binary. In particular,
  // cwd and npm_config_user_agent are not evidence of install ownership.
  const possible = new Set([
    ...parents(dirname(copy.invokedPackage)),
    ...parents(dirname(copy.packagePath)),
  ]);
  const owners: LocalOwner[] = [];
  for (const cwd of possible) {
    if (!ownsCopy(cwd, copy) || !inside(cwd, copy.invoked)) continue;
    const manifest = readJson(join(cwd, 'package.json'));
    // Package-manager-owned global manifests may declare chvm but are not
    // named application projects. Never reinterpret them as local when a
    // global probe is unavailable.
    if (
      !manifest ||
      typeof manifest.name !== 'string' ||
      !manifest.name ||
      manifest.name === 'chvm'
    )
      continue;
    const prod = object(manifest.dependencies)?.chvm;
    const dev = object(manifest.devDependencies)?.chvm;
    if (prod === undefined && dev === undefined) continue;
    if (
      object(manifest.optionalDependencies)?.chvm !== undefined ||
      object(manifest.peerDependencies)?.chvm !== undefined ||
      (prod !== undefined && dev !== undefined) ||
      'workspaces' in manifest ||
      parents(cwd).some(
        path =>
          existing(join(path, 'pnpm-workspace.yaml')) ||
          'workspaces' in (readJson(join(path, 'package.json')) ?? {})
      )
    ) {
      throw new Error(
        'Unsupported chvm dependency or workspace. Upgrade it with the original package manager.'
      );
    }

    const rangeText = prod ?? dev;
    const rangeMatch =
      typeof rangeText === 'string' ? basicRange.exec(rangeText) : null;
    // Do not turn aliases, tags, catalog entries, or linked dependencies into
    // normal registry dependencies. Accept only simple stable version pins.
    const range = rangeMatch?.[1];
    if (range !== '' && range !== '^' && range !== '~') {
      throw new Error(
        'This chvm declaration is not a simple stable version pin. Upgrade it manually.'
      );
    }

    const npm =
      existing(join(cwd, 'npm-shrinkwrap.json')) ||
      existing(join(cwd, 'package-lock.json'));
    const pnpm = existing(join(cwd, 'pnpm-lock.yaml'));
    const yarn = existing(join(cwd, 'yarn.lock'));
    const lockManagers = managers.filter(name => ({ npm, pnpm, yarn })[name]);
    const manager = lockManagers[0];
    const declared = manifest.packageManager;
    const pinned =
      typeof declared === 'string'
        ? /^(npm|pnpm|yarn)@(\d+\.\d+\.\d+)(?:\+sha(?:224|256|384|512)\.[a-f\d]+)?$/.exec(
            declared
          )
        : null;
    if (
      lockManagers.length !== 1 ||
      !manager ||
      (declared !== undefined && pinned?.[1] !== manager)
    ) {
      throw new Error(refusal);
    }
    const nodeModules = join(cwd, 'node_modules');
    if (manager !== 'pnpm' && isLinked(join(nodeModules, 'chvm')) !== false) {
      throw new Error(
        'This chvm installation is linked. Upgrade it with the original package manager.'
      );
    }
    const pnpmHome = process.env.PNPM_HOME;
    const container = dirname(cwd);
    const conventionalPnpmGlobal =
      (basename(container) === 'global' && /^\d+$/.test(basename(cwd))) ||
      (/^v\d+$/.test(basename(container)) &&
        basename(dirname(container)) === 'global');
    const conventionalYarnGlobal =
      basename(cwd) === 'global' && basename(container) === 'yarn';
    if (
      (manager === 'yarn' && conventionalYarnGlobal) ||
      (manager === 'pnpm' &&
        (conventionalPnpmGlobal ||
          (pnpmHome &&
            isAbsolute(pnpmHome) &&
            inside(join(pnpmHome, 'global'), cwd))))
    ) {
      throw new Error(refusal);
    }

    const npmHiddenLock = readJson(join(nodeModules, '.package-lock.json'));
    const npmNode = object(
      object(npmHiddenLock?.packages)?.['node_modules/chvm']
    );
    if (
      manager === 'npm' &&
      (npmNode?.version !== copy.version ||
        npmNode?.link === true ||
        typeof npmNode?.resolved !== 'string' ||
        !/^https?:\/\//i.test(npmNode.resolved))
    ) {
      throw new Error(refusal);
    }
    const pnpmMarker = existing(join(nodeModules, '.modules.yaml'));
    const npmMarker = existing(join(nodeModules, '.package-lock.json'));
    const yarnMarker =
      existing(join(nodeModules, '.yarn-integrity')) ||
      existing(join(nodeModules, '.yarn-state.yml'));
    if (
      (manager === 'npm' && (!npmMarker || pnpmMarker || yarnMarker)) ||
      (manager === 'pnpm' && (!pnpmMarker || npmMarker || yarnMarker)) ||
      (manager === 'yarn' && (!yarnMarker || npmMarker || pnpmMarker))
    ) {
      throw new Error(refusal);
    }
    const group = prod === undefined ? 'devDependencies' : 'dependencies';
    const declaredVersion = pinned?.[2];
    owners.push({
      cwd,
      manager,
      group,
      range,
      ...(declaredVersion ? { declaredVersion } : {}),
    });
  }
  if (owners.length > 1) throw new Error(refusal);
  return owners[0];
}

function commandFor(
  name: Manager,
  owner: string | undefined
): string[] | undefined {
  for (const path of (process.env.PATH ?? '').split(delimiter)) {
    if (
      !isAbsolute(path) ||
      (owner && (same(owner, path) || inside(owner, path)))
    )
      continue;
    const found =
      process.platform === 'win32'
        ? [
            join(path, name + '.exe'),
            join(path, name),
            join(path, name + '.cmd'),
          ]
        : [join(path, name)];
    for (const bin of found) {
      try {
        accessSync(bin, constants.X_OK);
        const entry = real(bin);
        if (
          !entry ||
          !lstatSync(entry).isFile() ||
          (owner && inside(owner, entry))
        )
          continue;
        if (process.platform !== 'win32' || /\.exe$/i.test(entry))
          return [entry];
        if (/\.[cm]?js$/i.test(entry)) return [process.execPath, entry];

        // Never feed .cmd or user-controlled paths to cmd.exe. Find the
        // standard JS entry for an npm, pnpm, Yarn Classic, or Corepack shim.
        const names: Record<Manager, readonly string[]> = {
          npm: ['npm/bin/npm-cli.js'],
          pnpm: [
            'pnpm/bin/pnpm.cjs',
            'pnpm/bin/pnpm.mjs',
            'corepack/dist/pnpm.js',
          ],
          yarn: [
            'yarn/bin/yarn.js',
            '@yarnpkg/cli-dist/bin/yarn.js',
            'corepack/dist/yarn.js',
          ],
        };
        for (const dir of [
          join(path, 'node_modules'),
          join(path, '..', 'node_modules'),
          // npm/pnpm create a Windows shim in <package>/node_modules/.bin.
          ...(basename(path) === '.bin' &&
          basename(dirname(path)) === 'node_modules'
            ? [dirname(path)]
            : []),
        ]) {
          for (const candidate of names[name]) {
            const js = real(join(dir, candidate));
            if (
              js &&
              (!owner || !inside(owner, js)) &&
              lstatSync(js).isFile()
            ) {
              return [process.execPath, js];
            }
          }
        }
        // A recognized but unsupported first executable must not cause us to
        // silently invoke a lower-priority alternative.
        return undefined;
      } catch {
        // This PATH entry does not contain a usable executable.
      }
    }
  }
  return undefined;
}

function managerRunner(
  name: Manager,
  owner: string | undefined
): ManagerRunner | undefined {
  const command = commandFor(name, owner);
  const bin = command?.[0];
  if (!bin) return undefined;
  return (args, cwd) => {
    const result = spawnSync(bin, [...command.slice(1), ...args], {
      cwd,
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // Malformed or unavailable tools must not stall non-mutating probes.
      timeout:
        ['add', 'install'].includes(args[0] ?? '') || args[1] === 'add'
          ? 180_000
          : 20_000,
      maxBuffer: 1024 * 1024,
      env: {
        ...process.env,
        // Existing Corepack installations may dispatch a pinned manager,
        // but the upgrade command must not install a different manager.
        COREPACK_ENABLE_NETWORK: '0',
        COREPACK_ENABLE_AUTO_PIN: '0',
        YARN_ENABLE_SCRIPTS: 'false',
        // Yarn Classic rebuilds config from scratch inside 'global add',
        // dropping the CLI flag. Its config environment survives that reload.
        ...(name === 'yarn' && args[0] === 'global'
          ? { YARN_IGNORE_SCRIPTS: 'true', npm_config_ignore_scripts: 'true' }
          : {}),
        YARN_ENABLE_TELEMETRY: '0',
      },
    });
    if (
      name === 'pnpm' &&
      args[0] === 'add' &&
      result.status !== 0 &&
      /\b(?:ERR_PNPM_NO_MATURE_MATCHING_VERSION|ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION)\b/.test(
        (result.stderr ?? '') + '\n' + (result.stdout ?? '')
      )
    ) {
      throw new Error(pnpmAgeRefusal);
    }
    if (
      name === 'pnpm' &&
      args[0] === 'add' &&
      args.includes('--global') &&
      result.status !== 0 &&
      /\bERR_PNPM_UNEXPECTED_VIRTUAL_STORE\b/.test(
        (result.stderr ?? '') + '\n' + (result.stdout ?? '')
      )
    ) {
      throw new Error(
        'pnpm refused to reuse its global virtual store. Resolve the store path with pnpm, then try again.'
      );
    }
    // Do not echo package-manager authentication or proxy diagnostics.
    return result.status === 0 && !result.error ? result.stdout : undefined;
  };
}

function absoluteOutput(value: string | undefined): string | undefined {
  const line = value?.trim();
  return line && isAbsolute(line) && !/[\r\n\0]/.test(line) ? line : undefined;
}

function pnpmGlobalPath(run: ManagerRunner, cwd: string): string | undefined {
  const list = json(run(['list', '--global', '--json', '--depth=0'], cwd));
  if (!Array.isArray(list)) return undefined;
  const matches = list.flatMap(value => {
    const dep = object(object(object(value)?.dependencies)?.chvm);
    const path =
      typeof dep?.path === 'string' && isAbsolute(dep.path)
        ? dep.path
        : undefined;
    return path && basename(path) === 'chvm' && dep?.from === 'chvm'
      ? [path]
      : [];
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function classify(copy: RunningCopy): Target {
  let owner: LocalOwner | undefined;
  // Global deployment directories may themselves contain a lockfile and
  // manifest. Resolve owners only after checking global roots when applicable.
  let ownerError: unknown;
  try {
    owner = localOwner(copy);
  } catch (error) {
    ownerError = error;
  }

  const root = parents(copy.packagePath).at(-1) ?? dirname(copy.packagePath);
  const targets: Target[] = [];
  for (const manager of managers) {
    if (owner && owner.manager !== manager) continue;
    const run = managerRunner(manager, owner?.cwd);
    if (!run) continue;
    const managerVersion = run(['--version'], owner?.cwd ?? root)?.trim();
    if (!managerVersion || !stableVersion.test(managerVersion)) continue;
    const isClassicYarn = manager === 'yarn' && managerVersion.startsWith('1.');
    if (manager === 'yarn' && !isClassicYarn) continue;

    const path =
      manager === 'npm'
        ? absoluteOutput(run(['root', '--global'], root))
        : manager === 'pnpm'
          ? absoluteOutput(run(['root', '--global'], root))
          : absoluteOutput(
              run(['global', 'dir', '--silent', '--non-interactive'], root)
            );
    if (!path) continue;
    let globalPath: string | undefined;
    if (manager === 'pnpm') {
      // pnpm 10 reports global/5/node_modules, while its global shim runs
      // global/5/.pnpm/... directly. Newer pnpm reports the shared global
      // deployment root. Still require the exact matching listed artifact.
      const legacy = basename(path) === 'node_modules';
      const scope = real(legacy ? dirname(path) : path);
      const proposed =
        scope && inside(scope, copy.invokedPackage)
          ? pnpmGlobalPath(run, root)
          : undefined;
      const physicalProposal = proposed && throughPhysicalParent(proposed);
      if (
        scope &&
        proposed &&
        physicalProposal &&
        inside(scope, physicalProposal) &&
        (!legacy || ownsCopy(scope, copy))
      )
        globalPath = proposed;
    } else {
      globalPath =
        manager === 'npm'
          ? join(path, 'chvm')
          : join(path, 'node_modules', 'chvm');
    }
    const current = globalPath && real(globalPath);
    if (
      globalPath &&
      current &&
      same(current, copy.packagePath) &&
      (manager === 'pnpm' || isLinked(globalPath) === false) &&
      readVersion(globalPath) === copy.version
    ) {
      targets.push({
        manager,
        cwd: root,
        managerVersion,
        global: true,
        run,
        installedVersion: () => {
          const updated =
            manager === 'pnpm' ? pnpmGlobalPath(run, root) : globalPath;
          return updated ? readVersion(updated) : undefined;
        },
      });
    }
  }
  if (targets.length > 1) throw new Error(refusal);
  if (targets[0]) return targets[0];
  if (ownerError instanceof Error) throw ownerError;
  if (!owner) throw new Error(refusal);
  const run = managerRunner(owner.manager, owner.cwd);
  const managerVersion = run?.(['--version'], owner.cwd)?.trim();
  if (
    !run ||
    !managerVersion ||
    !stableVersion.test(managerVersion) ||
    (owner.declaredVersion && owner.declaredVersion !== managerVersion)
  )
    throw new Error(refusal);
  if (owner.manager === 'yarn') {
    const expectedMarker = managerVersion.startsWith('1.')
      ? '.yarn-integrity'
      : '.yarn-state.yml';
    if (!existing(join(owner.cwd, 'node_modules', expectedMarker)))
      throw new Error(refusal);
  }
  const local = owner;
  return {
    manager: local.manager,
    cwd: local.cwd,
    global: false,
    managerVersion,
    run,
    owner: local,
    installedVersion: () =>
      readVersion(join(local.cwd, 'node_modules', 'chvm')),
  };
}

function latest(target: Target): string | undefined {
  const { manager, managerVersion, run, cwd } = target;
  if (manager !== 'yarn') {
    const value = json(
      run(['view', 'chvm', 'dist-tags.latest', '--json'], cwd)
    );
    return typeof value === 'string' && stableVersion.test(value)
      ? value
      : undefined;
  }
  if (managerVersion.startsWith('1.')) {
    const output = run(
      ['info', 'chvm', 'dist-tags.latest', '--json', '--non-interactive'],
      cwd
    );
    const values = output
      ?.split('\n')
      .map(line => object(json(line)))
      .filter(event => event?.type === 'inspect')
      .map(event => event?.data);
    const value = values?.length === 1 ? values[0] : undefined;
    return typeof value === 'string' && stableVersion.test(value)
      ? value
      : undefined;
  }
  const result = object(
    json(run(['npm', 'info', 'chvm', '--fields', 'dist-tags', '--json'], cwd))
  );
  const value = object(result?.['dist-tags'])?.latest;
  return typeof value === 'string' && stableVersion.test(value)
    ? value
    : undefined;
}

function checkPnpmReleaseAge(target: Target, expected: string): void {
  if (target.manager !== 'pnpm') return;
  const modern = Number(target.managerVersion.split('.')[0]) >= 11;
  // pnpm 11+ defaults to one day. An exact native add can accept a newer
  // fallback on non-strict configurations; don't turn a normal latest upgrade
  // into an implicit exception to the user's age policy.
  const readSetting = (key: string) => {
    const value = target.run(['config', 'get', key], target.cwd)?.trim();
    if (value === undefined) {
      throw new Error(
        'Could not verify pnpm release-age settings. The chvm installation was not changed.'
      );
    }
    return /^(?:undefined|null)?$/.test(value) ? undefined : value;
  };
  const rawAge = readSetting(
    modern ? 'minimumReleaseAge' : 'minimum-release-age'
  );
  const minimum = rawAge === undefined ? (modern ? 1440 : 0) : Number(rawAge);
  if (
    !Number.isSafeInteger(minimum) ||
    minimum < 0 ||
    (rawAge !== undefined && !/^\d+$/.test(rawAge))
  ) {
    throw new Error(
      'Could not verify pnpm release-age settings. The chvm installation was not changed.'
    );
  }
  if (minimum === 0) return;
  const times = object(
    json(target.run(['view', 'chvm', 'time', '--json'], target.cwd))
  );
  const published = times?.[expected];
  const stamp = typeof published === 'string' ? Date.parse(published) : NaN;
  const wallTime = Date.now();
  const rawReference = modern ? readSetting('referenceTime') : undefined;
  const cutoff =
    rawReference === undefined ? undefined : Date.parse(rawReference);
  const reference =
    cutoff === undefined ? wallTime : Math.min(wallTime, cutoff);
  if (!Number.isFinite(stamp) || !Number.isFinite(reference)) {
    throw new Error(
      'Could not verify that the latest chvm meets pnpm’s release-age policy. The installation was not changed.'
    );
  }
  const requiredAge = minimum * 60_000;
  if (stamp > reference - requiredAge) {
    // Explain the existing refusal only when the eligibility instant is exact
    // and representable. The comparison above remains the source of truth.
    const eligibleAt = stamp + requiredAge;
    const date = new Date(eligibleAt);
    // ISO date-only configuration is UTC; a date-time without a zone can
    // depend on the host and must not be presented as a verified UTC answer.
    if (
      typeof published !== 'string' ||
      !zonedPolicyDate.test(published) ||
      (rawReference !== undefined &&
        !zonedPolicyDate.test(rawReference) &&
        !isoPolicyDateOnly.test(rawReference)) ||
      !Number.isSafeInteger(requiredAge) ||
      !Number.isSafeInteger(eligibleAt) ||
      !Number.isFinite(date.getTime())
    )
      throw new Error(pnpmAgeRefusal);
    if (cutoff !== undefined && cutoff < eligibleAt)
      throw new Error(
        pnpmAgeBlock +
          ' Waiting alone won’t make this version eligible: pnpm’s configured reference time is earlier than the eligibility time.'
      );
    throw new Error(
      pnpmAgeBlock + ' Earliest retry (UTC): ' + date.toISOString() + '.'
    );
  }
}

function argsFor(target: Target, expected: string): string[] {
  const { manager, managerVersion, global, owner } = target;
  // Changing the version is the only requested manifest edit. Match the
  // original dependency group and simple semver prefix instead of moving it.
  const dev = owner?.group === 'devDependencies';
  const range = owner?.range;
  const exact = 'chvm@' + expected;
  if (manager === 'npm') {
    return global
      ? ['install', '--global', '--ignore-scripts', '--no-audit', exact]
      : [
          'install',
          '--global=false',
          '--workspaces=false',
          '--ignore-scripts',
          '--no-audit',
          dev ? '--save-dev' : '--save-prod',
          range ? '--save-prefix=' + range : '--save-exact',
          exact,
        ];
  }
  if (manager === 'pnpm') {
    // An existing lock can make pnpm add @latest reuse older metadata even
    // after a fresh view. Resolve a request anchored at the verified version.
    const pkg = 'chvm@' + (range ?? '') + expected;
    return global
      ? ['add', '--global', '--ignore-scripts', pkg]
      : [
          'add',
          '--global=false',
          '--ignore-scripts',
          dev ? '--save-dev' : '--save-prod',
          ...(range ? [] : ['--save-exact']),
          pkg,
        ];
  }
  if (managerVersion.startsWith('1.')) {
    const prefix =
      range === '^' ? '--caret' : range === '~' ? '--tilde' : '--exact';
    return global
      ? ['global', 'add', '--ignore-scripts', '--non-interactive', exact]
      : [
          'add',
          '--ignore-scripts',
          '--non-interactive',
          ...(dev ? ['--dev'] : []),
          prefix,
          exact,
        ];
  }
  // Modern Yarn ignores prefix switches for explicitly versioned requests.
  // Use the preflighted anchored range, or the exact stable version.
  return [
    'add',
    '--mode=skip-build',
    ...(dev ? ['--dev'] : []),
    'chvm@' + (range ?? '') + expected,
  ];
}

export function upgradeRunningChvm(argv: string | undefined): {
  manager: Manager;
  scope: 'global' | 'local';
  previous: string;
  installed: string;
} {
  const copy = readRunningCopy(argv);
  const target = classify(copy);
  const expected = latest(target);
  if (!expected)
    throw new Error(
      'Could not verify the package registry’s stable latest chvm version. Nothing was changed.'
    );
  const placement = {
    manager: target.manager,
    scope: target.global ? ('global' as const) : ('local' as const),
  };
  if (copy.version === expected)
    return { ...placement, previous: copy.version, installed: expected };
  const currentParts = copy.version.split('.').map(Number);
  const latestParts = expected.split('.').map(Number);
  for (const [index, current] of currentParts.entries()) {
    const candidate = latestParts[index] ?? 0;
    if (current < candidate) break;
    if (current > candidate) {
      throw new Error(
        'The registry’s latest chvm is older than this installation. No downgrade was attempted.'
      );
    }
  }
  checkPnpmReleaseAge(target, expected);
  const range = target.owner?.range;
  if (
    range &&
    (target.manager === 'pnpm' ||
      (target.manager === 'yarn' && !target.managerVersion.startsWith('1.')))
  ) {
    const selector = 'chvm@' + range + expected;
    const result =
      target.manager === 'pnpm'
        ? json(target.run(['view', selector, 'version', '--json'], target.cwd))
        : object(
            json(
              target.run(
                ['npm', 'info', selector, '--fields', 'version', '--json'],
                target.cwd
              )
            )
          )?.version;
    const versions = Array.isArray(result) ? result : [result];
    if (versions.length === 0 || !versions.every(value => value === expected)) {
      throw new Error(
        'The saved range does not resolve uniquely to the stable latest chvm. Upgrade it manually.'
      );
    }
  }
  // A changed target between probes must not be silently treated as success.
  if (
    target.installedVersion() !== copy.version ||
    real(copy.entry) === undefined
  )
    throw new Error(
      'The active chvm installation changed during verification. Try again.'
    );
  if (
    target.run(argsFor(target, expected), target.cwd) === undefined ||
    target.installedVersion() !== expected
  ) {
    throw new Error(
      'The package manager did not verify a successful upgrade. Check the original installation with that package manager.'
    );
  }
  if (target.owner) {
    const declaration = object(
      readJson(join(target.cwd, 'package.json'))?.[target.owner.group]
    )?.chvm;
    if (declaration !== target.owner.range + expected) {
      throw new Error(
        'The package manager changed the chvm dependency range unexpectedly. Review the project manifest.'
      );
    }
  }
  return { ...placement, previous: copy.version, installed: expected };
}
