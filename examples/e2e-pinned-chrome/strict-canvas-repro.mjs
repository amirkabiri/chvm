import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const pins = new Map([
  ['156.0.8078.80', 'fallback'],
  ['158.0.8127.107', 'drawable'],
]);
const phases = ['first', 'replay'];
const runner = fileURLToPath(new URL('./run.mjs', import.meta.url));

async function runPlaywright() {
  const { stdout } = await promisify(execFile)(process.execPath, [runner, 'playwright'], {
    cwd: dirname(runner),
    maxBuffer: 2 * 1024 * 1024,
  });
  return stdout;
}

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

export async function strictCanvasRepro(run = runPlaywright) {
  let stdout;
  try {
    // Exit zero is necessary: partial rows from a failing run are not proof.
    stdout = await run();
  } catch (cause) {
    throw new Error('Playwright evidence run failed. Run npm run e2e:playwright for local diagnostics.', { cause });
  }

  const observed = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith('{"phase":')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error('Malformed Playwright evidence row.');
    }
    if (row.phase === 'install') continue;
    requireEvidence(phases.includes(row.phase) && pins.has(row.browserVersion) &&
      row.runner === 'playwright' && row.chvmVersion === '1.8.0' &&
      row.layoutWidth === 137 && row.postCount === 1 &&
      row.mode === pins.get(row.browserVersion), 'Unexpected Playwright evidence.');
    const key = row.phase + ':' + row.browserVersion;
    requireEvidence(!observed.has(key), 'Duplicate Playwright evidence.');
    observed.set(key, row);
  }

  return phases.flatMap(phase => [...pins.keys()].map(browserVersion => {
    const row = observed.get(phase + ':' + browserVersion);
    requireEvidence(row, 'Missing Playwright evidence for ' + phase + ' ' + browserVersion + '.');
    // The unchanged Playwright spec already checked the browser's actual mode,
    // identity, click, layout, pixel and sandbox before this row was produced.
    const native = row.mode === 'drawable';
    return {
      phase,
      browserVersion,
      chvmVersion: row.chvmVersion,
      requirement: 'native-html-in-canvas',
      observedMode: row.mode,
      outcome: native ? 'pass' : 'fail',
      reason: native ? 'native-draw' : 'missing-native-draw',
    };
  }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const rows = await strictCanvasRepro();
    for (const row of rows) console.log(JSON.stringify(row));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
