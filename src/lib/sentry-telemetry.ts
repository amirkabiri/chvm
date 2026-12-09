import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { pathToFileURL } from 'node:url';
import type { Event, StackFrame } from '@sentry/node-core/light';
import packageJson from '../../package.json';
import { selectProxy } from './proxy-routing.js';

const dsn = 'https://00d480f1be6266cabd12a69889f212ae@o4504731452833792.ingest.us.sentry.io/4512573981065216';
const ingress = new URL(dsn);
const bundle = 'app:///dist/cli.cjs';
const release = 'chvm@' + packageJson.version;
const errorTimeout = 700;
const feedbackTimeout = 2500;
const eventIdPattern = /^[0-9a-f]{32}$/;
const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export type CliOperation =
  | 'install' | 'open' | 'update' | 'list' | 'uninstall' | 'which' | 'detect' | 'research'
  | 'arguments' | 'fatal' | 'browser-startup' | 'upgrade';

export function errorReportingEnabled(): boolean {
  return process.env.CHVM_ERROR_REPORTING === '1' && !sentryProxySelected();
}

// A frame is useful only when its stack location resolves to this exact bundled
// entry point. Never send the actual filename, function text, or stack string.
export function bundledFrames(error: unknown, filename: string): StackFrame[] {
  try {
    if (!(error instanceof Error) || typeof error.stack !== 'string') return [];
    const fileUrl = pathToFileURL(filename).href;
    const frames: StackFrame[] = [];
    for (const row of error.stack.slice(0, 32_000).split('\n').slice(1)) {
      if (!row.startsWith('    at ')) continue;
      const location = row.includes(' (') ? row.slice(row.lastIndexOf(' (') + 2, -1) : row.slice(7);
      const match = /^(.*):(\d{1,8}):(\d{1,8})$/.exec(location);
      if (!match || (match[1] !== filename && match[1] !== fileUrl)) continue;
      const lineno = Number(match[2]);
      const colno = Number(match[3]);
      if (lineno < 1 || colno < 1) continue;
      frames.push({ filename: bundle, abs_path: bundle, lineno, colno, in_app: true });
      if (frames.length === 16) break;
    }
    return frames.reverse();
  } catch {
    return [];
  }
}

function bundledDebugId(): string | undefined {
  try {
    // Official Sentry CLI appends the trailer after injecting the same ID in
    // the sourcemap. Local ordinary builds have no ID and do not send a guess.
    const trailer = readFileSync(__filename, 'utf8').slice(-2048);
    const id = /^\/\/# debugId=([^\r\n]+)$/m.exec(trailer)?.[1];
    return id && uuidPattern.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

// The SDK sender is deliberately direct and never bypasses chvm's proxy
// policy. Skip this optional request if an HTTPS proxy was selected.
export function sentryProxySelected(): boolean {
  return selectProxy(ingress, process.env) !== undefined;
}

type RequestBody = string | Uint8Array;
type EventRequest = (url: string, body: RequestBody, signal: AbortSignal) => Promise<number>;

const sendHttps: EventRequest = async (target, body, signal) => {
  const url = new URL(target);
  if (url.protocol !== 'https:' || url.host !== ingress.host || url.username || url.password ||
      url.pathname !== '/api/4512573981065216/envelope/' || sentryProxySelected()) return 0;
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: 'POST',
      agent: false,
      signal,
      headers: {
        'content-type': 'application/x-sentry-envelope',
        'content-length': Buffer.byteLength(body),
      },
    }, res => {
      res.once('error', reject);
      res.resume();
      res.once('end', () => resolve(res.statusCode ?? 0));
    });
    req.once('error', reject);
    req.end(body);
  });
};

type EventFactory = () => Event;
type ReportKind = 'event' | 'feedback';

// Test seam accepts a mock transport request below the real SDK's serializer.
// Production uses a fixed HTTPS recipient, no redirects and a bounded request.
export async function transmitSentry(
  kind: ReportKind,
  makePayload: EventFactory,
  milliseconds: number,
  send: EventRequest = sendHttps,
): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), milliseconds);
  try {
    const { LightNodeClient, createTransport, defaultStackParser } = await import('./sentry-node.js');
    if (controller.signal.aborted) return false;
    let accepted = false;
    const client = new LightNodeClient({
      dsn,
      release,
      environment: 'production',
      sampleRate: 1,
      sendDefaultPii: false,
      includeServerName: false,
      sendClientReports: false,
      stackParser: defaultStackParser,
      integrations: [],
      transport(options) {
        const transport = createTransport(options, async ({ body }) => {
          const statusCode = await send(options.url, body, controller.signal);
          accepted = statusCode >= 200 && statusCode < 300;
          return { statusCode };
        });
        return {
          send(envelope) {
            const id = envelope[0].event_id;
            if (controller.signal.aborted || typeof id !== 'string' || !eventIdPattern.test(id) ||
                envelope[1].length !== 1 || envelope[1][0]?.[0].type !== kind) {
              return Promise.resolve({});
            }
            // Drop every original SDK payload and header except the generated
            // ID. Rebuild from our small allowlist (also covers feedback).
            return transport.send([{ event_id: id, sent_at: new Date().toISOString() }, [[{ type: kind }, {
              ...makePayload(),
              event_id: id,
              timestamp: Date.now() / 1000,
              platform: 'node',
              release,
              environment: 'production',
            }]]]);
          },
          flush: (ms) => transport.flush(ms),
        };
      },
    });
    client.init();
    client.captureEvent(makePayload());
    const flushed = await client.close(milliseconds);
    return flushed && accepted;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

const reported = new WeakSet<Error>();

export function reportCliError(error: unknown, operation: CliOperation): Promise<boolean> | undefined {
  if (!errorReportingEnabled()) return;
  if (error instanceof Error) {
    if (reported.has(error)) return;
    reported.add(error);
  }
  const frames = bundledFrames(error, __filename);
  const debugId = frames.length ? bundledDebugId() : undefined;
  return transmitSentry('event', () => ({
    level: 'error',
    tags: { operation },
    fingerprint: ['{{ default }}', 'chvm', operation],
    exception: {
      values: [{
        type: 'ChvmError',
        value: 'chvm command failed',
        ...(frames.length ? { stacktrace: { frames } } : {}),
      }],
    },
    ...(debugId ? { debug_meta: { images: [{
      type: 'sourcemap' as const,
      code_file: bundle,
      debug_id: debugId,
    }] } } : {}),
  }), errorTimeout);
}

export function sendFeedback(message: string): Promise<boolean> {
  // Same schema as the documented Sentry Node captureFeedback() event, with
  // no global SDK client or scope and no extra user, capture context or hint.
  return transmitSentry('feedback', () => ({
    type: 'feedback',
    contexts: { feedback: { message, source: 'custom' } },
  }), feedbackTimeout);
}
