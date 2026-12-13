import { createInterface } from 'node:readline';
import type { Command } from 'commander';
import { sendFeedback, sentryProxySelected } from '../lib/sentry-telemetry.js';
import { diagnosticExcerpt, readRecentCommandDiagnostics, type CommandDiagnostic } from '../lib/command-diagnostics.js';
import { getChvmHome } from '../lib/storage.js';

// Leave headroom under Sentry's default 4096 feedback-message limit, regardless
// of whether the receiving server counts characters or encoded bytes.
const messageLimitBytes = 3800;
const excerptLimitBytes = 900;
const separator = '\n\n';

interface FeedbackIO {
  interactive: boolean;
  proxySelected?: boolean;
  ask: (prompt: string) => Promise<string | undefined>;
  recent?: () => CommandDiagnostic[];
  write: (line: string) => void;
  send: (message: string) => Promise<boolean>;
}

export async function collectFeedback(io: FeedbackIO): Promise<boolean> {
  if (!io.interactive) {
    io.write('Feedback needs an interactive terminal. Nothing was sent.');
    return false;
  }
  if (io.proxySelected) {
    io.write('This chvm version cannot send feedback through the configured HTTPS proxy. Nothing was sent.');
    return false;
  }
  io.write('Feedback goes to Sentry and the chvm maintainer. Do not include secrets or personal details.');
  const answer = await io.ask('One-line feedback: ');
  if (answer === undefined) {
    io.write('Feedback canceled. Nothing was sent.');
    return true;
  }
  const input = answer.trim();
  if (!input || input.length > 2000 || Buffer.byteLength(input, 'utf8') > messageLimitBytes || /[\p{C}\p{Zl}\p{Zp}]/u.test(input)) {
    io.write('Use 1–2,000 plain-text characters (at most 3,800 UTF-8 bytes) on one line. Nothing was sent.');
    return false;
  }
  let message = input;
  const budget = Math.min(excerptLimitBytes,
    messageLimitBytes - Buffer.byteLength(input, 'utf8') - Buffer.byteLength(separator, 'utf8'));
  let excerpt: ReturnType<typeof diagnosticExcerpt> | undefined;
  if (budget > 0 && io.recent) {
    try {
      excerpt = diagnosticExcerpt(io.recent(), budget);
    } catch {
      // Diagnostic history may be absent or inaccessible. Keep text-only feedback.
    }
  }
  if (excerpt?.text) {
    io.write('Optional local diagnostics to include:\n' + excerpt.text);
    if (excerpt.hasLaunchDispatch) {
      io.write("'launch-dispatched' means chvm asked the browser to open. It doesn't confirm that a window appeared or the browser stayed open.");
    }
    const choice = await io.ask('Type include to add these lines, or press Enter to leave them out: ');
    if (choice === undefined) {
      io.write('Feedback canceled. Nothing was sent.');
      return true;
    }
    if (choice === 'include') message += separator + excerpt.text;
  } else {
    io.write('No command history will be attached. Only your feedback text will be sent.');
  }
  io.write('Text to send: ' + message);
  const confirmation = await io.ask('Type send to submit it, or press Enter to cancel: ');
  if (confirmation !== 'send') {
    io.write('Feedback canceled. Nothing was sent.');
    return true;
  }
  if (!(await io.send(message))) {
    io.write('Could not confirm submission to Sentry. Feedback may not have been received.');
    return false;
  }
  io.write('Sentry accepted your feedback.');
  return true;
}

export function registerFeedbackCommand(program: Command): void {
  program.command('feedback')
    .allowExcessArguments(false)
    .description('Review and send optional feedback to the chvm maintainer via Sentry')
    .action(async () => {
      const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
      const rl = interactive
        ? createInterface({ input: process.stdin, output: process.stdout })
        : undefined;
      let closed = false;
      rl?.once('close', () => { closed = true; });
      try {
        const ok = await collectFeedback({
          interactive,
          proxySelected: sentryProxySelected(),
          recent: () => readRecentCommandDiagnostics(getChvmHome()),
          write: line => process.stdout.write(line + '\n'),
          send: sendFeedback,
          ask: prompt => new Promise(resolve => {
            if (!rl || closed) return resolve(undefined);
            const cancel = () => resolve(undefined);
            rl.once('close', cancel);
            rl.question(prompt, answer => {
              rl.removeListener('close', cancel);
              resolve(answer);
            });
          }),
        });
        if (!ok) process.exitCode = 1;
      } finally {
        rl?.close();
      }
    });
}
