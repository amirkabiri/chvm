import { CHANNELS } from './shared/constants.js';

// This is an identity preview, not a public-manifest schema or write path.
const targetPlatform = { Mac_Arm: 'Mac', Win_x64: 'Windows' } as const;

type Channel = (typeof CHANNELS)[number];
type Target = keyof typeof targetPlatform;
type ReleasePlatform = (typeof targetPlatform)[Target];
type Candidate = {
  version: string;
  channel: Channel;
  chromium_main_branch_position: number;
  platform: ReleasePlatform;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isChannel(value: unknown): value is Channel {
  return CHANNELS.some(channel => channel === value);
}

function validVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(
      value
    ) &&
    value
      .split('.')
      .every(
        part =>
          Number.isSafeInteger(Number(part)) && String(Number(part)) === part
      )
  );
}

function positiveSafeRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function parseArchiveRevision(
  value: unknown,
  target: Target,
  index: number
): number {
  if (
    isRecord(value) &&
    value.target === target &&
    typeof value.revision === 'string'
  ) {
    const number = Number(value.revision);
    if (positiveSafeRevision(number) && String(number) === value.revision)
      return number;
  }
  throw new TypeError(
    `Invalid exact target revision identifier at row ${index}.`
  );
}

function parseRelease(
  value: unknown,
  platform: ReleasePlatform,
  index: number
): Candidate | null {
  if (
    !isRecord(value) ||
    !validVersion(value.version) ||
    !isChannel(value.channel) ||
    value.platform !== platform
  ) {
    throw new TypeError(`Invalid release record at row ${index}.`);
  }
  const revision = value.chromium_main_branch_position;
  // Known upstream null means there is no revision to join, not an exact match.
  if (revision === null) return null;
  if (!positiveSafeRevision(revision))
    throw new TypeError(`Invalid release revision at row ${index}.`);
  return {
    version: value.version,
    channel: value.channel,
    platform,
    chromium_main_branch_position: revision,
  };
}

function prefer(
  candidate: Candidate,
  previous: Candidate | undefined
): boolean {
  return (
    previous === undefined ||
    CHANNELS.indexOf(candidate.channel) < CHANNELS.indexOf(previous.channel)
  );
}

export function previewCatalog(
  target: string,
  rawReleases: unknown,
  rawExactMatches: unknown
) {
  if (target !== 'Mac_Arm' && target !== 'Win_x64')
    throw new TypeError('Unsupported preview target.');
  if (!Array.isArray(rawReleases) || !Array.isArray(rawExactMatches)) {
    throw new TypeError(
      'Release and exact target revision inputs must be arrays.'
    );
  }

  const exact = new Set<number>();
  for (const [index, raw] of rawExactMatches.entries()) {
    const revision = parseArchiveRevision(raw, target, index);
    if (exact.has(revision))
      throw new TypeError(
        `Duplicate exact target revision identifier at row ${index}.`
      );
    exact.add(revision);
  }

  // Decide channel priority at each revision before choosing per major,
  // matching the legacy join. Input order wins equal-priority ties.
  const byRevision = new Map<number, Candidate>();
  for (const [index, raw] of rawReleases.entries()) {
    const sane = parseRelease(raw, targetPlatform[target], index);
    if (!sane || !exact.has(sane.chromium_main_branch_position)) continue;
    const revision = sane.chromium_main_branch_position;
    if (prefer(sane, byRevision.get(revision))) byRevision.set(revision, sane);
  }

  const byMajor = new Map<number, Candidate>();
  for (const revision of exact) {
    const candidate = byRevision.get(revision);
    if (!candidate) continue;
    const major = Number(
      candidate.version.slice(0, candidate.version.indexOf('.'))
    );
    // Keep the first eligible match, even if no second one ever appears.
    if (prefer(candidate, byMajor.get(major))) byMajor.set(major, candidate);
  }

  if (byMajor.size === 0)
    throw new Error('No eligible exact matches; no catalog candidate.');
  const rows = [...byMajor.entries()]
    .sort(([a], [b]) => b - a)
    .map(([, row]) => row);
  return { mode: 'preview-only' as const, target, rows };
}
