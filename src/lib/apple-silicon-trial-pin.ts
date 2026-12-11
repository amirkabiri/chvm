import reviewed from './apple-silicon-trial-pins.json';

type ReviewedRow = (typeof reviewed)[number];

type TrialArchitecture = 'x86_64' | 'arm64';

export interface AppleSiliconTrialPin {
  readonly milestone: number;
  readonly revision: string;
  readonly architecture: TrialArchitecture;
  readonly identifier: string;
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
  if (!row) return undefined;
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
    stagingPayload: JSON.stringify(row),
  });
}
