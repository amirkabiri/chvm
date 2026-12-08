import { Agent, ProxyAgent, type Dispatcher } from 'undici';
import { selectProxy } from './proxy-routing.js';

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;
const proxyAgents = new Map<string, ProxyAgent>();
const directAgent = new Agent();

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
    const agent = new ProxyAgent({ uri: proxy.origin, token, proxyTunnel: false });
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
      response = await fetch(url.href, options);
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
