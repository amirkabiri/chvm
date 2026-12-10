import { describe, expect, it, jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { bundledFrames, errorReportingEnabled, reportCliError, transmitSentry } from '../../src/lib/sentry-telemetry.js';
import { observeEarlyBrowserExit } from '../../src/lib/browser-startup-observation.js';
import { collectFeedback } from '../../src/commands/feedback.js';

describe('opt-in Sentry telemetry', () => {
  it('does not request a report by default', () => {
    const old = process.env.CHVM_ERROR_REPORTING;
    try {
      delete process.env.CHVM_ERROR_REPORTING;
      expect(errorReportingEnabled()).toBe(false);
      expect(reportCliError(new Error('private data'), 'install')).toBeUndefined();
      process.env.CHVM_ERROR_REPORTING = 'true';
      expect(errorReportingEnabled()).toBe(false);
    } finally {
      if (old === undefined) delete process.env.CHVM_ERROR_REPORTING;
      else process.env.CHVM_ERROR_REPORTING = old;
    }
  });

  it('only keeps generated locations in the exact chvm bundle', () => {
    const error = new Error('https://user:token@private.example/super-secret');
    error.stack = [
      error.toString(),
      '    at privateFunction (/Users/secret/chvm/dist/cli.cjs:12:34)',
      '    at checkHelper (/virtual/other/dist/cli.cjs:56:78)',
      '    at /Users/secret/chvm/dist/cli.cjs:2:5',
    ].join('\n');
    expect(bundledFrames(error, '/Users/secret/chvm/dist/cli.cjs')).toEqual([
      { filename: 'app:///dist/cli.cjs', abs_path: 'app:///dist/cli.cjs', lineno: 2, colno: 5, in_app: true },
      { filename: 'app:///dist/cli.cjs', abs_path: 'app:///dist/cli.cjs', lineno: 12, colno: 34, in_app: true },
    ]);
  });

  it('uses the real SDK serializer, with no user or runtime context', async () => {
    const send = jest.fn(async (_url: string, body: string | Uint8Array) => {
      const [header, item, payload] = Buffer.from(body).toString().trimEnd().split('\n').map(line => JSON.parse(line));
      expect(Object.keys(header)).toEqual(['event_id','sent_at']);
      expect(item).toEqual({ type: 'event' });
      expect(Object.keys(payload).sort()).toEqual(['environment','event_id','exception','platform','release','tags','timestamp']);
      expect(payload.exception.values[0]).toEqual({ type: 'ChvmError', value: 'chvm command failed' });
      expect(payload.tags).toEqual({ operation: 'uninstall' });
      return 200;
    });
    const ok = await transmitSentry('event', () => ({
      tags: { operation: 'uninstall' },
      exception: { values: [{ type: 'ChvmError', value: 'chvm command failed' }] },
    }), 2000, send);
    expect(ok).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('reports feedback success only on ingest HTTP acceptance', async () => {
    const feedback = () => ({ type: 'feedback' as const, contexts: { feedback: { message: 'A clear report', source: 'custom' } } });
    const send = jest.fn(async (_url: string, body: string | Uint8Array) => {
      const [header, item, payload] = Buffer.from(body).toString().trimEnd().split('\n').map(line => JSON.parse(line));
      expect(Object.keys(header)).toEqual(['event_id','sent_at']);
      expect(item).toEqual({ type: 'feedback' });
      expect(payload.contexts).toEqual({ feedback: { message: 'A clear report', source: 'custom' } });
      expect(payload.user).toBeUndefined();
      return 200;
    });
    expect(await transmitSentry('feedback', feedback, 2000, send)).toBe(true);
    expect(await transmitSentry('feedback', feedback, 2000, async () => 429)).toBe(false);
    expect(await transmitSentry('feedback', feedback, 2000, async () => { throw new Error('network'); })).toBe(false);
  });

  it('bounds a stalled request', async () => {
    const send = jest.fn((_url: string, _body: string | Uint8Array, signal: AbortSignal) =>
      new Promise<number>(resolve => signal.addEventListener('abort', () => resolve(0), { once: true })));
    expect(await transmitSentry('event', () => ({ message: 'redacted' }), 100, send)).toBe(false);
    if (send.mock.calls.length > 0) expect(send.mock.calls[0][2].aborted).toBe(true);
  });
});

describe('interactive feedback', () => {
  function fake(answers: (string | undefined)[], interactive = true, accepted = true) {
    return {
      interactive,
      ask: jest.fn(async (_prompt: string) => answers.shift()),
      write: jest.fn(),
      send: jest.fn(async (_message: string) => accepted),
    };
  }
  it('does not read or send piped input', async () => {
    const io = fake(['never send', 'send'], false);
    expect(await collectFeedback(io)).toBe(false);
    expect(io.ask).not.toHaveBeenCalled();
    expect(io.send).not.toHaveBeenCalled();
  });
  it('does not attempt feedback when a configured proxy must be used', async () => {
    const io = { ...fake(['never prompt', 'send']), proxySelected: true };
    expect(await collectFeedback(io)).toBe(false);
    expect(io.write).toHaveBeenCalledWith(expect.stringContaining('configured HTTPS proxy'));
    expect(io.ask).not.toHaveBeenCalled();
    expect(io.send).not.toHaveBeenCalled();
  });
  it('does not submit without affirmative consent', async () => {
    const io = fake(['  hello   ', '']);
    expect(await collectFeedback(io)).toBe(true);
    expect(io.write).toHaveBeenCalledWith('Text to send: hello');
    expect(io.send).not.toHaveBeenCalled();
  });
  it('submits only the exact trimmed, reviewed plain text', async () => {
    const io = fake(['  hello   ', 'send']);
    expect(await collectFeedback(io)).toBe(true);
    expect(io.send).toHaveBeenCalledWith('hello');
  });
  it('makes text-only feedback explicit when local history is empty or inaccessible', async () => {
    for (const recent of [() => [], () => { throw new Error('private diagnostics path'); }]) {
      const io = { ...fake(['hello', 'send']), recent };
      expect(await collectFeedback(io)).toBe(true);
      expect(io.write).toHaveBeenCalledWith('No command history will be attached. Only your feedback text will be sent.');
      expect(io.write).not.toHaveBeenCalledWith(expect.stringContaining('private diagnostics path'));
      expect(io.ask).toHaveBeenCalledTimes(2);
      expect(io.send).toHaveBeenCalledTimes(1);
      expect(io.send).toHaveBeenCalledWith('hello');
    }
  });
  it('rejects terminal control characters and oversized input', async () => {
    for (const value of ['\u001b[31mred', 'a'.repeat(2001)]) {
      const io = fake([value, 'send']);
      expect(await collectFeedback(io)).toBe(false);
      expect(io.send).not.toHaveBeenCalled();
    }
  });
  it('gives a qualified failure when the receiver does not accept', async () => {
    const io = fake(['hello', 'send'], true, false);
    expect(await collectFeedback(io)).toBe(false);
    expect(io.write).not.toHaveBeenCalledWith('Sentry accepted your feedback.');
  });
});

describe('bounded browser startup observation', () => {
  function child() { return new EventEmitter() as unknown as ChildProcess; }
  it('detects an immediate abnormal exit without retaining its code', async () => {
    const proc = child();
    const result = observeEarlyBrowserExit(proc);
    proc.emit('exit', 38, null);
    expect(await result).toBe('nonzero-exit');
  });
  it('distinguishes known fatal signals from ordinary stop or clean exits', async () => {
    for (const [code, signal, expected] of [[0, null, undefined], [null, 'SIGTERM', undefined], [null, 'SIGSEGV', 'fatal-signal']]) {
      const proc = child();
      const result = observeEarlyBrowserExit(proc);
      proc.emit('exit', code, signal);
      expect(await result).toBe(expected);
    }
  });
  it('stops observing a still-running browser when the window ends', async () => {
    const proc = child();
    expect(await observeEarlyBrowserExit(proc, 2)).toBeUndefined();
    expect(proc.listenerCount('exit')).toBe(0);
  });
});
