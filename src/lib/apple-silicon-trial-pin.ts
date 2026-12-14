import {
  pinMacSnapshotArchive,
  type SnapshotArchive,
} from './snapshot-archive-metadata.js';
import reviewed from './apple-silicon-trial-pins.json';
import alternate from './apple-silicon-m80-alternate.json';

type ReviewedRow = (typeof reviewed)[number];

type TrialArchitecture = 'x86_64' | 'arm64';

export interface AppleSiliconTrialPin {
  readonly milestone: number;
  readonly revision: string;
  readonly architecture: TrialArchitecture;
  readonly identifier: string;
  readonly version: string;
  readonly sha256: string;
  readonly archive: Readonly<SnapshotArchive>;
  readonly stagingPayload: string;
}

const byRevision = new Map<string, ReviewedRow>();
const byMilestone = new Map<number, ReviewedRow>();
for (const row of reviewed) {
  const revision = row.pin.name.split('/')[1];
  if (!revision || byRevision.has(revision) || byMilestone.has(row.milestone)) {
    throw new Error('Invalid packaged Apple Silicon trial index.');
  }
  byRevision.set(revision, row);
  byMilestone.set(row.milestone, row);
}

/** Match only literal, reviewed revisions or explicit M-prefixed milestone anchors. */
export function findAppleSiliconTrialPin(
  selector: string
): AppleSiliconTrialPin | undefined {
  const row = /^M[1-9][0-9]{1,2}(?![\s\S])/.test(selector)
    ? byMilestone.get(Number(selector.slice(1)))
    : byRevision.get(selector);
  return row ? decodeTrialPin(row) : undefined;
}

function decodeTrialPin(row: {
  milestone: number;
  pin: { name: string; generation: string; size: number; crc32c: string };
  inventory: { version: string; architecture: string; sha256: string };
}): AppleSiliconTrialPin {
  const [prefix, revision] = row.pin.name.split('/');
  const cpu = row.inventory.architecture;
  if (
    !revision ||
    !(
      (prefix === 'Mac' && cpu === 'x86_64') ||
      (prefix === 'Mac_Arm' && cpu === 'arm64')
    )
  ) {
    throw new Error('Invalid packaged Apple Silicon trial identity.');
  }
  return Object.freeze({
    milestone: row.milestone,
    revision,
    architecture: cpu,
    identifier: `${prefix}/${revision}`,
    version: row.inventory.version,
    sha256: row.inventory.sha256,
    archive: pinMacSnapshotArchive({
      prefix,
      revision,
      generation: row.pin.generation,
      size: row.pin.size,
      crc32c: row.pin.crc32c,
    }),
    stagingPayload: JSON.stringify(row),
  });
}

// Do not add the alternate to the milestone or research revision indexes.
export const appleSiliconM80Alternate = decodeTrialPin(alternate);

export function listAppleSiliconTrialPins(): readonly AppleSiliconTrialPin[] {
  return reviewed.map(row => {
    const pin = findAppleSiliconTrialPin(`M${row.milestone}`);
    if (!pin) throw new Error('Missing packaged Apple Silicon trial identity.');
    return pin;
  });
}
