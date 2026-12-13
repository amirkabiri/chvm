import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
  chmodSync, closeSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  commandDiagnostic, diagnosticExcerpt, recordCommandDiagnostic,
  readRecentCommandDiagnostics, type CommandDiagnostic,
} from '../../src/lib/command-diagnostics.js';
import { approvedLinuxDiagnosticMounts, linuxDiagnosticMountsAllow, linuxOpenMountId, localLinuxDiagnosticPath } from '../../src/lib/command-diagnostics-mounts.js';
import { collectFeedback } from '../../src/commands/feedback.js';
import { transmitSentry } from '../../src/lib/sentry-telemetry.js';

const dirs: string[] = [];
const privateHome = () => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'chvm-diagnostics-test-')));
  dirs.push(home);
  return home;
};
afterEach(() => { for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true }); });
const row = { v: 1, command: 'open', outcome: 'command-failed', elapsedMs: 200 } as const;

describe('sanitized command diagnostics', () => {
  it('records only allowlisted operations, quantized monotonic timing and stable outcomes', () => {
    expect(commandDiagnostic('open', 184.123, 1)).toEqual(row);
    expect(commandDiagnostic('update', 132, 0)).toEqual({ v: 1, command: 'update', elapsedMs: 100, outcome: 'ok' });
    expect(commandDiagnostic('upgrade', 90, 0)).toEqual({
      v: 1, command: 'upgrade', elapsedMs: 100, outcome: 'ok',
    });
    expect(commandDiagnostic('open', 132, 0)).toMatchObject({ elapsedMs: 100, outcome: 'launch-dispatched' });
    expect(commandDiagnostic('update', 9999999, 130)).toMatchObject({ elapsedMs: 300000, outcome: 'interrupted' });
    expect(commandDiagnostic('update', Number.NaN, 0)).toBeUndefined();
    for (const command of ['feedback', 'detect', 'ls', 'which', 'research', 'worker', 'open secret']) {
      expect(commandDiagnostic(command, 100, 0)).toBeUndefined();
    }
  });

  it('labels the rounded cap without implying an exact five-minute duration', () => {
    const below = commandDiagnostic('update', 299_949, 0);
    const boundary = commandDiagnostic('update', 299_950, 0);
    const long = commandDiagnostic('update', 1_800_000, 0);
    expect(below?.elapsedMs).toBe(299_900);
    expect(boundary?.elapsedMs).toBe(300_000);
    expect(long).toEqual(boundary);
    expect(diagnosticExcerpt([below!], 120).text).toContain('| 299900 ms');
    const capped = 'Recent chvm command diagnostics (newest first):\n- update | ok | about 5 min or longer';
    const bytes = Buffer.byteLength(capped);
    expect(diagnosticExcerpt([boundary!], bytes).text).toBe(capped);
    expect(diagnosticExcerpt([long!], bytes - 1).text).toBe('');
  });

  it('uses a strict byte limit and never includes injected or partial output', () => {
    const bad = { ...row, rawError: 'secret-token\x1b[31m' };
    expect(diagnosticExcerpt([bad, row], 100).text).toBe('Recent chvm command diagnostics (newest first):\n- open | command-failed | 200 ms');
    expect(diagnosticExcerpt([row], 70).text).toBe('');
  });
});

const fixturePath = join(realpathSync.native(tmpdir()), 'chvm-diagnostics-test-inert', 'command-diagnostics');
const fixtureCanStore = process.platform === 'linux' && localLinuxDiagnosticPath(fixturePath);
const localLinux = process.platform === 'linux' &&
  (process.env.GITHUB_ACTIONS === 'true' || fixtureCanStore) ? it : it.skip;
describe('bounded private storage', () => {
  localLinux('rotates no more than 16 records without exposing protected payload fields', () => {
    const home = privateHome();
    for (let index = 0; index < 50; index++) recordCommandDiagnostic(home, { ...row, elapsedMs: index * 100 });
    const directory = join(home, 'command-diagnostics');
    const files = readdirSync(directory);
    expect(files).toHaveLength(16);
    expect(lstatSync(directory).mode & 0o777).toBe(0o700);
    expect(files.map(file => lstatSync(join(directory, file))).every(info =>
      (info.mode & 0o777) === 0o600 && info.nlink === 1 && info.size <= 256)).toBe(true);
    expect(readRecentCommandDiagnostics(home)).toHaveLength(16);
  });

  localLinux('retains only recent complete records and prunes expired records on the next write', () => {
    const home = privateHome();
    recordCommandDiagnostic(home, row);
    const path = join(home, 'command-diagnostics', 'slot-0.json');
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    utimesSync(path, old, old);
    expect(readRecentCommandDiagnostics(home)).toEqual([]);
    const later = { ...row, command: 'update', outcome: 'ok' } as const;
    recordCommandDiagnostic(home, later);
    expect(readRecentCommandDiagnostics(home)).toEqual([later]);
    expect(readFileSync(path, 'utf8')).not.toContain('command-failed');
  });

  localLinux('does not mistake a concurrently newer timestamp for an expired record', () => {
    const home = privateHome();
    recordCommandDiagnostic(home, row);
    const path = join(home, 'command-diagnostics', 'slot-0.json');
    const ahead = new Date(Date.now() + 5000);
    utimesSync(path, ahead, ahead);
    const second = { ...row, command: 'install' } as const;
    recordCommandDiagnostic(home, second);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(row);
    expect(readRecentCommandDiagnostics(home)).toEqual([second]);
  });

  localLinux('skips symlink ancestors, non-private diagnostics, and external links without changing targets', () => {
    const home = privateHome();
    const foreign = privateHome();
    const secret = join(foreign, 'external.json');
    writeFileSync(secret, '{"secret":"unchanged"}', { mode: 0o600 });
    const alias = join(foreign, 'home-link');
    symlinkSync(home, alias);
    recordCommandDiagnostic(alias, row);
    expect(existsSync(join(home, 'command-diagnostics'))).toBe(false);
    const directory = join(home, 'command-diagnostics');
    symlinkSync(foreign, directory);
    recordCommandDiagnostic(home, row);
    expect(readRecentCommandDiagnostics(home)).toEqual([]);
    expect(readdirSync(foreign).sort()).toEqual(['external.json', 'home-link']);
    rmSync(directory);
    mkdirSync(directory, { mode: 0o700 });
    chmodSync(directory, 0o777);
    recordCommandDiagnostic(home, row);
    expect(readdirSync(directory)).toEqual([]);
    chmodSync(directory, 0o700);
    symlinkSync(secret, join(directory, 'slot-0.json'));
    linkSync(secret, join(directory, 'slot-1.json'));
    recordCommandDiagnostic(home, row);
    expect(readRecentCommandDiagnostics(home)).toEqual([row]);
    expect(readFileSync(secret, 'utf8')).toBe('{"secret":"unchanged"}');
    expect(lstatSync(join(directory, 'slot-0.json')).isSymbolicLink()).toBe(true);
  });

  localLinux('does not wait on another writer or read malformed stale pending bytes', () => {
    const home = privateHome();
    const directory = join(home, 'command-diagnostics');
    mkdirSync(directory, { mode: 0o700 });
    writeFileSync(join(directory, 'slot-0.json.pending'), 'secret-temp', { mode: 0o600 });
    writeFileSync(join(directory, 'slot-1.json'), JSON.stringify({ ...row, metadata: 'secret' }), { mode: 0o600 });
    expect(readRecentCommandDiagnostics(home)).toEqual([]);
    recordCommandDiagnostic(home, row);
    expect(readRecentCommandDiagnostics(home)).toEqual([row]);
    expect(readFileSync(join(directory, 'slot-0.json.pending'), 'utf8')).toBe('secret-temp');
  });

  it('fails closed instead of claiming POSIX permission checks on an unsupported host', () => {
    if (fixtureCanStore) return;
    const home = privateHome();
    recordCommandDiagnostic(home, row);
    expect(existsSync(join(home, 'command-diagnostics'))).toBe(false);
    expect(readRecentCommandDiagnostics(home)).toEqual([]);
  });
});

describe('Linux diagnostic mount gate', () => {
  const entry = (point: string, fs: string) => `25 20 8:1 / ${point} rw shared:1 - ${fs} fixture rw\n`;
  const root = entry('/', 'ext4');
  const log = '/var/lib/private/command-diagnostics';

  it('accepts a known local filesystem and excludes only exact component ancestors', () => {
    expect(linuxDiagnosticMountsAllow(root + entry('/var/lib/other', 'nfs4'), log)).toBe(true);
    expect(linuxDiagnosticMountsAllow(root + entry('/var/lib/private-but-not-the-same', 'nfs4'), log)).toBe(true);
    expect(linuxDiagnosticMountsAllow(root + entry('/var/lib/private', 'tmpfs'), log)).toBe(true);
  });

  it('refuses remote, union, unknown, and per-slot mounts before opening a slot', () => {
    for (const fs of ['nfs4', 'cifs', 'fuse.sshfs', 'overlay', 'zfs', 'not-known']) {
      expect(linuxDiagnosticMountsAllow(entry('/', fs) + entry('/var', 'ext4'), log)).toBe(false);
      expect(linuxDiagnosticMountsAllow(root + entry('/var/lib/private', fs), log)).toBe(false);
    }
    expect(linuxDiagnosticMountsAllow(root + entry(log, 'ext4'), log)).toBe(false);
    expect(linuxDiagnosticMountsAllow(root + entry(log + '/slot-0.json', 'tmpfs'), log)).toBe(false);
  });

  localLinux('distinguishes real temporary storage and procfs by opened mount identity', () => {
    const home = privateHome();
    const permitted = approvedLinuxDiagnosticMounts(join(home, 'command-diagnostics'));
    expect(permitted).toBeDefined();
    const safe = openSync(home, 'r');
    const other = openSync('/proc', 'r');
    try {
      expect(permitted?.has(linuxOpenMountId(safe)!)).toBe(true);
      expect(linuxOpenMountId(other)).toBeDefined();
      expect(permitted?.has(linuxOpenMountId(other)!)).toBe(false);
    } finally {
      closeSync(other);
      closeSync(safe);
    }
  });

  it('fails closed on absent, undecodable, truncated, or malformed mount tables', () => {
    expect(linuxDiagnosticMountsAllow('', log)).toBe(false);
    expect(linuxDiagnosticMountsAllow(entry('/var', 'ext4'), log)).toBe(false);
    expect(linuxDiagnosticMountsAllow(root.slice(0, -1), log)).toBe(false);
    expect(linuxDiagnosticMountsAllow(root + entry('/\\999', 'ext4'), log)).toBe(false);
    expect(linuxDiagnosticMountsAllow(root + entry('/var/private\\040dir', 'nfs4'),
      '/var/private dir/command-diagnostics')).toBe(false);
  });
});

describe('diagnostics feedback consent', () => {
  const launch = { v: 1, command: 'open', outcome: 'launch-dispatched', elapsedMs: 200 } as const;
  const launchNote = "'launch-dispatched' means chvm asked the browser to open. It doesn't confirm that a window appeared or the browser stayed open.";
  const launchExcerpt = 'Recent chvm command diagnostics (newest first):\n- open | launch-dispatched | 200 ms';

  function fixture(answers: (string | undefined)[]) {
    return {
      interactive: true,
      ask: jest.fn(async (_prompt: string) => answers.shift()),
      write: jest.fn(),
      recent: (): CommandDiagnostic[] => [row],
      send: jest.fn(async (_message: string) => true),
    };
  }

  it('defaults to the user text only even when diagnostic slots exist', async () => {
    const io = fixture(['  delayed   ', '', 'send']);
    expect(await collectFeedback(io)).toBe(true);
    expect(io.send).toHaveBeenCalledWith('delayed');
    expect(io.write).toHaveBeenCalledWith('Text to send: delayed');
  });

  it('keeps text-only feedback available if recent diagnostics cannot be read', async () => {
    const io = fixture(['offline history', 'send']);
    io.recent = () => { throw new Error('history unavailable'); };
    expect(await collectFeedback(io)).toBe(true);
    expect(io.ask).toHaveBeenCalledTimes(2);
    expect(io.send).toHaveBeenCalledTimes(1);
    expect(io.send).toHaveBeenCalledWith('offline history');
  });

  it('requires both explicit inclusion and a separate confirmation of the exact combined payload', async () => {
    const io = fixture(['  delayed   ', 'include', 'send']);
    expect(await collectFeedback(io)).toBe(true);
    const message = 'delayed\n\nRecent chvm command diagnostics (newest first):\n- open | command-failed | 200 ms';
    expect(io.send).toHaveBeenCalledTimes(1);
    expect(io.send).toHaveBeenCalledWith(message);
    expect(io.write).toHaveBeenCalledWith('Text to send: ' + message);
    expect(io.write).not.toHaveBeenCalledWith(launchNote);
    const canceled = fixture(['delayed', 'include', '']);
    expect(await collectFeedback(canceled)).toBe(true);
    expect(canceled.send).not.toHaveBeenCalled();
  });

  it('explains a retained launch request before asking for consent without changing the payload', async () => {
    const io = fixture(['report', 'include', 'send']);
    io.recent = () => [launch];
    const answer = io.ask.getMockImplementation()!;
    io.ask.mockImplementation(async prompt => {
      if (prompt.startsWith('Type include')) {
        expect(io.write.mock.calls.slice(-2)).toEqual([
          ['Optional local diagnostics to include:\n' + launchExcerpt],
          [launchNote],
        ]);
      }
      return answer(prompt);
    });
    expect(await collectFeedback(io)).toBe(true);
    const message = 'report\n\n' + launchExcerpt;
    expect(io.write).toHaveBeenCalledWith('Text to send: ' + message);
    expect(io.send.mock.calls).toEqual([[message]]);
  });

  it('does not explain an older launch row removed by the UTF-8 budget', async () => {
    const text = '界'.repeat(1233);
    const io = fixture([text, 'include', 'send']);
    io.recent = () => [{ v: 1, command: 'install', outcome: 'ok', elapsedMs: 100 }, launch];
    expect(await collectFeedback(io)).toBe(true);
    const message = text + '\n\nRecent chvm command diagnostics (newest first):\n- install | ok | 100 ms';
    expect(io.write).not.toHaveBeenCalledWith(launchNote);
    expect(io.write).toHaveBeenCalledWith('Text to send: ' + message);
    expect(io.send.mock.calls).toEqual([[message]]);
  });

  it('still sends only the feedback text when explained history is omitted', async () => {
    const io = fixture(['report', '', 'send']);
    io.recent = () => [launch];
    expect(await collectFeedback(io)).toBe(true);
    expect(io.write).toHaveBeenCalledWith(launchNote);
    expect(io.write).toHaveBeenCalledWith('Text to send: report');
    expect(io.send.mock.calls).toEqual([['report']]);
  });

  it.each([[undefined], ['include', '']])('still honors cancellation when launch history was shown (%j)', async (...choices) => {
    const io = fixture(['report', ...choices]);
    io.recent = () => [launch];
    expect(await collectFeedback(io)).toBe(true);
    expect(io.write).toHaveBeenCalledWith(launchNote);
    expect(io.write).toHaveBeenCalledWith('Feedback canceled. Nothing was sent.');
    expect(io.send).not.toHaveBeenCalled();
  });

  it('previews and sends the same capped timing through the mock feedback transport', async () => {
    const io = fixture(['slow install', 'include', 'send']);
    io.recent = () => [{ v: 1, command: 'install', outcome: 'ok', elapsedMs: 300_000 }];
    expect(await collectFeedback(io)).toBe(true);
    const payload = 'slow install\n\nRecent chvm command diagnostics (newest first):\n- install | ok | about 5 min or longer';
    expect(io.write).toHaveBeenCalledWith('Text to send: ' + payload);
    expect(io.send).toHaveBeenCalledTimes(1);
    expect(io.send).toHaveBeenCalledWith(payload);
  });

  it('never adds a separator or asks to include when a full line cannot fit', async () => {
    const text = '界'.repeat(1255); // 3765 UTF-8 bytes, enough for text, not a diagnostic line.
    const io = fixture([text, 'send']);
    expect(await collectFeedback(io)).toBe(true);
    expect(io.ask).toHaveBeenCalledTimes(2);
    expect(io.send).toHaveBeenCalledWith(text);
    const tooLong = fixture(['界'.repeat(1267), 'send']);
    expect(await collectFeedback(tooLong)).toBe(false);
    expect(tooLong.send).not.toHaveBeenCalled();
  });

  it('preserves multilingual input exactly and drops the oldest complete lines', async () => {
    const text = 'آزمایش界😀'.repeat(191);
    const io = fixture([text, 'include', 'send']);
    io.recent = () => Array.from({ length: 16 }, (_, i) => ({ ...row, elapsedMs: (i + 2) * 100 }));
    expect(await collectFeedback(io)).toBe(true);
    const actual = io.send.mock.calls[0]?.[0] ?? '';
    const [preserved, excerpt] = actual.split('\n\n');
    expect(preserved).toBe(text);
    expect(Buffer.byteLength(actual)).toBeLessThanOrEqual(3800);
    const lines = excerpt.split('\n').slice(1);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThan(16);
    expect(lines).toEqual(Array.from({ length: lines.length }, (_, i) =>
      `- open | command-failed | ${(i + 2) * 100} ms`));
    expect(io.write).toHaveBeenCalledWith('Text to send: ' + actual);
  });

  localLinux('serializes one exact feedback item from the preview even if history changes before consent', async () => {
    const home = privateHome();
    recordCommandDiagnostic(home, row);
    const changed = { ...row, command: 'install', elapsedMs: 900 } as const;
    const content = 'Review only what I saw';
    const expected = content + '\n\nRecent chvm command diagnostics (newest first):\n- open | command-failed | 200 ms';
    const readHistory = jest.fn(() => readRecentCommandDiagnostics(home));
    const captured: string[] = [];
    const send = (message: string) => transmitSentry('feedback', () => ({
      type: 'feedback',
      contexts: { feedback: { message, source: 'custom' } },
    }), 2000, async (_url, body) => {
      captured.push(Buffer.from(body).toString());
      return 200;
    });
    const io = fixture([content, 'include', 'send']);
    io.ask.mockImplementation(async (prompt) => {
      if (prompt.startsWith('Type send ')) {
        // A write from another command after preview must not alter the
        // snapshot, even though the actual store has changed before consent.
        recordCommandDiagnostic(home, changed);
        expect(readRecentCommandDiagnostics(home)).toContainEqual(changed);
        return 'send';
      }
      return prompt.startsWith('One-line ') ? content : 'include';
    });
    expect(await collectFeedback({ ...io, recent: readHistory, send })).toBe(true);
    expect(readHistory).toHaveBeenCalledTimes(1);
    expect(io.write).toHaveBeenCalledWith('Text to send: ' + expected);
    expect(captured).toHaveLength(1);
    const lines = captured[0].trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[1])).toEqual({ type: 'feedback' });
    expect(JSON.parse(lines[2]).contexts.feedback.message).toBe(expected);
    expect(captured[0]).not.toContain('install');
  });
});
