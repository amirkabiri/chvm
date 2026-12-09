import { isIP } from 'node:net';
import { Agent, Client, ProxyAgent, buildConnector, fetch as bundledFetch, type Dispatcher } from 'undici';
import { selectProxy } from './proxy-routing.js';

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;
const proxyAgents = new Map<string, ProxyAgent>();
const directAgent = new Agent();
const useBundledFetch = Number(process.versions.undici?.split('.')[0]) >= 7;
// Undici 7+ uses a different dispatch-handler API from our Undici 6 agents.
// Keep fetch and the explicit direct/proxy dispatcher on the same API.
function dispatchFetch(url: string, options: RequestInit & { dispatcher: Dispatcher }) {
  return useBundledFetch ? bundledFetch(url, options) : fetch(url, options);
}

function proxyDispatcher(value: string): Dispatcher {
  const cached = proxyAgents.get(value);
  if (cached) return cached;
  let proxy: URL;
  try {
    proxy = new URL(value);
  } catch {
    throw new Error('Invalid HTTP proxy URL; use a full http:// or https:// URL.');
  }
  if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') {
    throw new Error('Unsupported proxy URL scheme; use http:// or https://.');
  }
  try {
    if (proxy.pathname !== '/' || proxy.search || proxy.hash) throw new Error();
    const token = proxy.username || proxy.password
      ? `Basic ${Buffer.from(
          `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
        ).toString('base64')}`
      : undefined;
    // Keep credentials out of the agent URL and the origin request.
    const proxyHostname = proxy.hostname.replace(/^\[|\]$/g, '');
    const connect = proxy.protocol === 'https:' && isIP(proxyHostname) ? buildConnector({}) : undefined;
    const agent = new ProxyAgent({
      uri: proxy.origin,
      ...(token ? { token } : {}),
      proxyTunnel: false,
      // RFC 6066 forbids IP literals in SNI. Keep the original IP for
      // dialing and certificate identity checks; omit only the SNI name.
      ...(connect ? {
        clientFactory: (origin: URL, options: object) => new Client(origin, {
          ...options,
          connect: (options, callback) => connect({ ...options, servername: '' }, callback),
        }),
      } : {}),
    });
    proxyAgents.set(value, agent);
    return agent;
  } catch {
    throw new Error('Invalid HTTP proxy configuration.');
  }
}

function httpUrl(input: string, base?: URL): URL {
  try {
    const result = new URL(input, base);
    if (
      (result.protocol === 'http:' || result.protocol === 'https:') &&
      !result.username && !result.password
    ) return result;
  } catch {
    // Never echo invalid URLs; they can contain credentials or signed queries.
  }
  throw new Error('Expected an HTTP(S) URL without embedded credentials.');
}

/** GET catalog, metadata, or archive content using chvm's environment policy. */
export async function fetchHttp(
  input: string,
  init?: Pick<RequestInit, 'headers' | 'signal'> & { rejectRedirects?: boolean }
): Promise<Response> {
  let url = httpUrl(input);
  const headers = new Headers(init?.headers);
  headers.delete('proxy-authorization');
  for (let hops = 0; ; hops++) {
    const proxy = selectProxy(url, process.env);
    // Pass an explicit dispatcher even for bypasses so runtime-wide Node
    // proxy settings cannot override chvm's selection.
    const dispatcher = proxy ? proxyDispatcher(proxy) : directAgent;
    const options = { headers, redirect: 'manual' as const, dispatcher, signal: init?.signal };
    let response: Response;
    try {
      response = await dispatchFetch(url.href, options);
    } catch {
      throw new Error(proxy
        ? 'HTTP request through the configured proxy failed.'
        : 'HTTP request failed.');
    }
    const location = response.headers.get('location');
    if (!REDIRECT_CODES.has(response.status) || location === null) return response;
    await response.body?.cancel().catch(() => {});
    if (init?.rejectRedirects) throw new Error('Refusing a redirect for a pinned HTTP request.');
    if (hops >= MAX_REDIRECTS) throw new Error('Too many HTTP redirects.');
    const next = httpUrl(location, url);
    if (url.protocol === 'https:' && next.protocol !== 'https:') {
      throw new Error('Refusing an HTTPS-to-HTTP redirect.');
    }
    if (next.origin !== url.origin) {
      headers.delete('authorization');
      headers.delete('cookie');
    }
    url = next;
  }
}
