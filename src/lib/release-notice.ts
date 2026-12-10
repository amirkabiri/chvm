import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { fetchHttp } from './http-transport.js';

const interval = 600_000;
const maxCacheAge = 86_400_000;
const launchWindow = 30_000;
const maxStateBytes = 2_048;
const maxResponseBytes = 8_192;
const releaseUrl = 'https://registry.npmjs.org/-/package/chvm/dist-tags';
const versionPattern =
  /^(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})$/;
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

interface State {
  schema: 1;
  attempt: { started: number; ticket: string; pending: boolean };
  cached?: { latest: string; checked: number };
  shown?: string;
}

type Write = (value: State) => void;

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isStableReleaseVersion(value: unknown): value is string {
  return typeof value === 'string' && versionPattern.test(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function decodeState(raw: unknown): State {
  const value = asRecord(raw);
  const a = asRecord(value?.attempt);
  const c = asRecord(value?.cached);
  if (
    value?.schema !== 1 ||
    !validTime(a?.started) ||
    typeof a?.ticket !== 'string' ||
    !uuidPattern.test(a.ticket) ||
    typeof a.pending !== 'boolean' ||
    (value.cached !== undefined &&
      (!isStableReleaseVersion(c?.latest) || !validTime(c?.checked))) ||
    (value.shown !== undefined && !isStableReleaseVersion(value.shown))
  )
    throw new Error('Invalid notice state');
  const cached =
    isStableReleaseVersion(c?.latest) && validTime(c?.checked)
      ? { latest: c.latest, checked: c.checked }
      : undefined;
  return {
    schema: 1,
    attempt: { started: a.started, ticket: a.ticket, pending: a.pending },
    ...(cached ? { cached } : {}),
    ...(isStableReleaseVersion(value.shown) ? { shown: value.shown } : {}),
  };
}

function readState(file: string): State | undefined {
  let fd: number;
  try {
    if (!lstatSync(file).isFile())
      throw new Error('Expected regular notice state');
    fd = openSync(
      file,
      constants.O_RDONLY |
        (process.platform === 'win32'
          ? 0
          : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxStateBytes)
      throw new Error('Invalid notice state size');
    const data = Buffer.alloc(maxStateBytes + 1);
    const length = readSync(fd, data, 0, data.byteLength, null);
    if (length > maxStateBytes) throw new Error('Invalid notice state size');
    return decodeState(JSON.parse(data.toString('utf8', 0, length)));
  } finally {
    closeSync(fd);
  }
}

function locked<T>(
  home: string,
  operation: (old: State | undefined, write: Write) => T,
  create = false
): T | undefined {
  try {
    const dir = join(home, '.release-notice');
    if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) return;
    const file = join(dir, 'state.json');
    const release = lockfile.lockSync(file, {
      realpath: false,
      stale: 30_000,
      update: 10_000,
      retries: 0,
    });
    try {
      return operation(readState(file), value => {
        const tmp = join(dir, `.state-${randomUUID()}.tmp`);
        try {
          writeFileSync(tmp, JSON.stringify(value), {
            flag: 'wx',
            mode: 0o600,
          });
          renameSync(tmp, file);
        } finally {
          try {
            unlinkSync(tmp);
          } catch {
            /* Nothing left to clean. */
          }
        }
      });
    } finally {
      release();
    }
  } catch {
    // Background housekeeping may be skipped. Never delay or break a CLI command.
    return undefined;
  }
}

function newer(candidate: string, current: string): boolean {
  const old = current.split('.').map(Number);
  for (const [index, part] of candidate.split('.').map(Number).entries()) {
    const previous = old[index] ?? 0;
    if (part !== previous) return part > previous;
  }
  return false;
}

export function eligibleForReleaseNotice(
  env: NodeJS.ProcessEnv,
  interactive: boolean
): boolean {
  if (
    !interactive ||
    env.NODE_OPTIONS?.trim() ||
    env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  )
    return false;
  const disabled = new Set([
    'ci',
    'continuous_integration',
    'github_actions',
    'gitlab_ci',
    'tf_build',
    'chvm_disable_update_check',
    'npm_config_offline',
    'pnpm_config_offline',
    'yarn_enable_offline_mode',
  ]);
  return !Object.entries(env).some(
    ([key, value]) =>
      disabled.has(key.toLowerCase()) &&
      value !== undefined &&
      !/^(?:0|false|no|off)?$/i.test(value.trim())
  );
}

/** Call before reserving this invocation's attempt: never show its own result. */
export function claimCachedReleaseNotice(
  home: string,
  current: string,
  now: number
): string | undefined {
  if (!isStableReleaseVersion(current) || !validTime(now)) return;
  return locked(home, (old, write) => {
    const cache = old?.cached;
    if (
      !old ||
      !cache ||
      now < cache.checked ||
      now - cache.checked >= maxCacheAge ||
      (old.shown !== undefined && !newer(cache.latest, old.shown)) ||
      !newer(cache.latest, current)
    )
      return;
    write({ ...old, shown: cache.latest });
    return cache.latest;
  });
}

/** Reserve before spawning. A failed launch still consumes the rate-limit window. */
export function reserveReleaseCheck(
  home: string,
  now: number
): string | undefined {
  if (!validTime(now)) return;
  return locked(
    home,
    (old, write) => {
      if (old && now - old.attempt.started < interval) return;
      const ticket = randomUUID();
      write({
        schema: 1,
        ...old,
        attempt: { started: now, ticket, pending: true },
      });
      return ticket;
    },
    true
  );
}

async function parseLatest(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return;
  try {
    if (!response.ok) return;
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length > maxResponseBytes) return;
      chunks.push(item.value);
    }
    const decoded = new TextDecoder('utf8', { fatal: true }).decode(
      Buffer.concat(chunks)
    );
    const version = asRecord(JSON.parse(decoded))?.latest;
    return isStableReleaseVersion(version) ? version : undefined;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Called only by the detached worker, which should also enforce a hard exit deadline. */
export async function runReleaseNoticeWorker({
  home,
  ticket,
  now = Date.now,
  request = fetchHttp,
  timeout = 2500,
}: {
  home: string;
  ticket: string;
  now?: () => number;
  request?: typeof fetchHttp;
  timeout?: number;
}): Promise<void> {
  if (!uuidPattern.test(ticket) || !validTime(now())) return;
  const admitted = locked(home, (old, write) => {
    if (!old || old.attempt.ticket !== ticket || !old.attempt.pending)
      return false;
    const age = now() - old.attempt.started;
    if (age < 0 || age > launchWindow) return false;
    write({ ...old, attempt: { ...old.attempt, pending: false } });
    return true;
  });
  if (!admitted) return;

  try {
    const signal = AbortSignal.timeout(timeout);
    const response = await request(releaseUrl, {
      headers: { Accept: 'application/json', 'User-Agent': 'chvm' },
      signal,
      rejectRedirects: true,
    });
    const latest = await parseLatest(response);
    if (!latest || signal.aborted) return;
    locked(home, (old, write) => {
      const checked = now();
      if (
        !old ||
        old.attempt.ticket !== ticket ||
        !validTime(checked) ||
        checked < old.attempt.started ||
        checked < (old.cached?.checked ?? 0)
      )
        return;
      write({ ...old, cached: { latest, checked } });
    });
  } catch {
    // Preserve the last successful observation after any failure.
  }
}
