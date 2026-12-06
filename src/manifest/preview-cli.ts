import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { previewCatalog } from './preview-catalog.js';

const usage =
  'Usage: node --import tsx src/manifest/preview-cli.ts --target Mac_Arm|Win_x64 --releases <json> --matches <json>';
const allowedFlags = new Set(['--target', '--releases', '--matches']);

function parseArgs(args: string[]) {
  if (args.length !== 6) throw new Error(usage);
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (
      !flag ||
      !allowedFlags.has(flag) ||
      values.has(flag) ||
      !value ||
      value.startsWith('-')
    ) {
      throw new Error(usage);
    }
    values.set(flag, value);
  }

  const target = values.get('--target');
  const releases = values.get('--releases');
  const matches = values.get('--matches');
  if ((target !== 'Mac_Arm' && target !== 'Win_x64') || !releases || !matches) {
    throw new Error(usage);
  }
  return { target, releases, matches };
}

async function readJson(
  file: string,
  option: '--releases' | '--matches'
): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new Error(`Could not read the ${option} JSON file.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`The ${option} file is not valid JSON.`);
  }
}

async function main() {
  const { target, releases, matches } = parseArgs(process.argv.slice(2));
  const [rawReleases, rawMatches] = await Promise.all([
    readJson(releases, '--releases'),
    readJson(matches, '--matches'),
  ]);
  process.stdout.write(
    JSON.stringify(previewCatalog(target, rawReleases, rawMatches), null, 2) +
      '\n'
  );
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return (
      realpathSync.native(entry) ===
      realpathSync.native(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch((error: unknown) => {
    process.stderr.write(
      (error instanceof Error ? error.message : 'Catalog preview failed.') +
        '\n'
    );
    process.exitCode = 1;
  });
}
