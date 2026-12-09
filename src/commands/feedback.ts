import { createInterface } from 'node:readline';
import type { Command } from 'commander';
import { sendFeedback, sentryProxySelected } from '../lib/sentry-telemetry.js';

interface FeedbackIO {
  interactive: boolean;
  proxySelected?: boolean;
  ask: (prompt: string) => Promise<string | undefined>;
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
  if (!input || input.length > 2000 || /[\p{C}\p{Zl}\p{Zp}]/u.test(input)) {
    io.write('Use 1–2,000 plain-text characters on one line. Nothing was sent.');
    return false;
  }
  io.write('Text to send: ' + input);
  const confirmation = await io.ask('Type send to submit it, or press Enter to cancel: ');
  if (confirmation !== 'send') {
    io.write('Feedback canceled. Nothing was sent.');
    return true;
  }
  if (!(await io.send(input))) {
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
