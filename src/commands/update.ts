/**
 * update command - Update the list of available Chromium versions
 */

import chalk from 'chalk';
import ora from 'ora';
import { Command } from 'commander';
import { getChvmHome, ensureChvmDir } from '../lib/storage.js';
import { fetchHttp } from '../lib/http-transport.js';
import { getPlatformInfo } from '../lib/platform-check.js';
import { catalogPath, getManifestTarget } from '../lib/chromium-catalog-target.js';
import { CachedChromiumCatalogTooLarge, MAX_CACHED_CHROMIUM_CATALOG_BYTES, readCachedChromiumCatalog } from '../lib/cached-chromium-catalog.js';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'path';

const MANIFEST_TTL_MS = 60 * 60 * 1000;
const MANIFEST_TIMEOUT_SECONDS = 30;
const EMPTY_CATALOG = 'No Chromium versions are available in this catalog.';
// All served catalogs are under 40 KiB. Allow room for substantially wider
// coverage while bounding decoded data before JSON parsing.
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

async function readManifestBody(body: Response['body']): Promise<unknown> {
  const invalid = 'Invalid Chromium version manifest JSON.';
  if (!body) throw new Error(invalid);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const text: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // Fetch supplies decoded bytes. Content-Length might describe gzip or
      // be absent, so enforce the limit on the stream itself.
      bytes += value.byteLength;
      if (bytes > MAX_MANIFEST_BYTES) {
        void reader.cancel().catch(() => {});
        throw new Error('Chromium catalog download exceeds 4 MiB.');
      }
      text.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    reader.releaseLock();
  }
  text.push(decoder.decode());
  try {
    return JSON.parse(text.join(''));
  } catch {
    // Parser errors can echo the body of an invalid upstream response.
    throw new Error(invalid);
  }
}

// Validate the fields the CLI consumes without discarding upstream metadata.
function isManifest(data: unknown): data is unknown[] {
  return (
    Array.isArray(data) &&
    data.every((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null) return false;
      const item = entry as Record<string, unknown>;
      const revision = item.chromium_main_branch_position;
      return (
        typeof item.version === 'string' &&
        /^\d+\.\d+\.\d+\.\d+$/.test(item.version) &&
        typeof item.channel === 'string' &&
        (revision === null ||
          (typeof revision === 'number' &&
            Number.isSafeInteger(revision) &&
            revision > 0))
      );
    })
  );
}

async function freshManifestLength(
  path: string,
  requireNonEmpty: boolean
): Promise<number | undefined> {
  try {
    const content = await readCachedChromiumCatalog(path, MANIFEST_TTL_MS);
    if (content === undefined) return;
    const data: unknown = JSON.parse(content);
    return isManifest(data) && (!requireNonEmpty || data.length > 0)
      ? data.length
      : undefined;
  } catch {
    // An absent or unreadable cache must not prevent a refresh.
    return undefined;
  }
}

async function replaceManifest(
  chvmHome: string,
  destination: string,
  data: unknown[]
): Promise<void> {
  const content = JSON.stringify(data, null, 2);
  if (Buffer.byteLength(content) > MAX_CACHED_CHROMIUM_CATALOG_BYTES) {
    throw new CachedChromiumCatalogTooLarge();
  }
  const tmpDir = await mkdtemp(join(chvmHome, '.manifest-'));
  const tmpPath = join(tmpDir, 'available.json');
  try {
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, destination);
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function fetchManifest(url: string, force: boolean | undefined): Promise<unknown> {
  const signal = AbortSignal.timeout(MANIFEST_TIMEOUT_SECONDS * 1000);
  try {
    // One deadline covers redirects, response headers and the entire body.
    const response = await fetchHttp(url, {
      signal,
      ...(force ? { headers: { 'Cache-Control': 'no-cache' } } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${response.status}`);
    }
    const data = await readManifestBody(response.body);
    signal.throwIfAborted();
    return data;
  } catch (error) {
    if (signal.aborted) {
      throw new Error(`Chromium catalog download timed out after ${MANIFEST_TIMEOUT_SECONDS} seconds.`);
    }
    throw error;
  }
}

export interface UpdateCommandOptions {
  force?: boolean;
}

export type UpdateCompletion =
  | { ok: true }
  | { ok: false; error: unknown };

export async function updateCommand(
  options: UpdateCommandOptions
): Promise<UpdateCompletion> {
  try {
    const chvmHome = getChvmHome();
    await ensureChvmDir(chvmHome);
    const manifestPlatform = getManifestTarget();
    if (!manifestPlatform) {
      throw new Error(`Your platform is not supported yet: ${process.platform} ${process.arch}`);
    }
    const path = catalogPath(chvmHome, manifestPlatform);
    const { isSupported: requireNonEmpty } = getPlatformInfo();

    if (!options.force) {
      const length = await freshManifestLength(path, requireNonEmpty);
      if (length !== undefined) {
        console.log(
          length === 0
            ? chalk.yellow(`Using cached list. ${EMPTY_CATALOG} Use --force to refresh.`)
            : chalk.green(`Using cached list (${length} versions). Use --force to refresh.`)
        );
        return { ok: true };
      }
    }

    const spinner = ora('Fetching available Chromium versions...').start();

    try {
      const data = await fetchManifest(
        `https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest/${manifestPlatform}.json`,
        options.force
      );
      if (!isManifest(data))
        throw new Error('Invalid Chromium version manifest');
      if (requireNonEmpty && data.length === 0)
        throw new Error('Empty Chromium version manifest; existing cache left unchanged.');
      await replaceManifest(chvmHome, path, data);
      if (data.length === 0) {
        spinner.info(chalk.yellow(EMPTY_CATALOG));
      } else {
        spinner.succeed(chalk.green(`Updated! ${data.length} versions available.`));
      }
      return { ok: true };
    } catch (error) {
      spinner.fail(chalk.red(`Failed to update: ${(error as Error).message}`));
      throw error;
    }
  } catch (error) {
    return { ok: false, error };
  }
}

export function registerUpdateCommand(
  program: Command,
  complete: (result: UpdateCompletion) => Promise<void>
): void {
  program
    .command('update')
    .description('Update the list of available Chromium versions')
    .option('--force', 'Force update, bypass cache')
    .action(async (options: UpdateCommandOptions) =>
      complete(await updateCommand(options))
    );
}
