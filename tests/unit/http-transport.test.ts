import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { once } from 'node:events';
import { createServer, request, type RequestListener, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchHttp } from '../../src/lib/http-transport.js';
import { selectProxy } from '../../src/lib/proxy-routing.js';
import { downloadWithProgress } from '../../src/lib/downloader.js';

describe('chvm proxy selection', () => {
  const env = {
    HTTP_PROXY: 'http://upper.test',
    http_proxy: 'http://lower.test',
    HTTPS_PROXY: 'https://secure.test',
    ALL_PROXY: 'http://fallback.test',
    NO_PROXY: 'example.test,.internal.test:443,*.private.test,[::1]:8443',
  };
  const route = (url: string) => selectProxy(new URL(url), env);

  it('prefers lowercase per-scheme values, then the ALL_PROXY fallback', () => {
    expect(route('http://public.test')).toBe('http://lower.test');
    expect(route('https://public.test')).toBe('https://secure.test');
    expect(selectProxy(new URL('https://public.test'), {
      ...env, HTTPS_PROXY: '', all_proxy: 'https://lower-fallback.test',
    })).toBe('https://lower-fallback.test');
    expect(selectProxy(new URL('http://public.test'), { HTTPS_PROXY: 'http://secure.test' })).toBeUndefined();
  });

  it('matches bypass hosts, suffix boundaries, and explicit/default ports', () => {
    expect(route('https://example.test')).toBeUndefined();
    expect(route('https://other.example.test')).toBe('https://secure.test');
    expect(route('https://a.internal.test')).toBeUndefined();
    expect(route('https://notinternal.test')).toBe('https://secure.test');
    expect(route('https://a.internal.test:8443')).toBe('https://secure.test');
    expect(route('https://a.private.test')).toBeUndefined();
    expect(route('https://[::1]:8443')).toBeUndefined();
    expect(route('https://[::1]')).toBe('https://secure.test');
  });

  it('gives lowercase NO_PROXY precedence, including a wildcard bypass', () => {
    expect(selectProxy(new URL('http://public.test'), { ...env, no_proxy: '*' })).toBeUndefined();
  });
});

describe('chvm HTTP transport against loopback', () => {
  const proxyKeys = ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'];
  let saved: Record<string, string | undefined>;
  let servers: Server[];

  function clearProxyEnv() {
    for (const key of Object.keys(process.env)) {
      if (proxyKeys.includes(key.toLowerCase())) delete process.env[key];
    }
  }

  beforeEach(() => {
    servers = [];
    saved = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      proxyKeys.includes(key.toLowerCase())
    ));
    clearProxyEnv();
  });

  afterEach(async () => {
    clearProxyEnv();
    for (const [key, value] of Object.entries(saved)) {
      if (value !== undefined) process.env[key] = value;
    }
    await Promise.all(servers.map(server => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    })));
  });

  async function listen(handler: RequestListener): Promise<URL> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    return new URL(`http://127.0.0.1:${address.port}`);
  }

  it('streams archive bytes via ALL_PROXY and passes proxy auth only to the proxy', async () => {
    const body = Buffer.from([0, 1, 255, 69, 10, 25]);
    let originAuth: string | undefined;
    let proxyAuth: string | undefined;
    const origin = await listen((req, res) => {
      originAuth = req.headers['proxy-authorization'];
      res.writeHead(200, { 'Content-Length': body.length });
      res.write(body.subarray(0, 3));
      setImmediate(() => res.end(body.subarray(3)));
    });
    const proxy = await listen((req, res) => {
      proxyAuth = req.headers['proxy-authorization'];
      // Only the explicit loopback fixture is routed; never forward externally.
      const target = new URL(req.url ?? '/', origin);
      if (target.origin !== origin.origin || target.pathname !== '/archive') {
        res.writeHead(403).end();
        return;
      }
      const upstream = request(target, reply => {
        res.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(res);
      });
      upstream.on('error', () => res.writeHead(502).end());
      upstream.end();
    });
    proxy.username = 'fixture-user';
    proxy.password = 'fixture-pass';
    process.env.ALL_PROXY = proxy.href;
    const home = await mkdtemp(join(tmpdir(), 'chvm-proxy-'));
    try {
      const file = join(home, 'archive.zip');
      await downloadWithProgress(new URL('/archive', origin).href, file);
      expect(await readFile(file)).toEqual(body);
      expect(proxyAuth).toBe('Basic ' + Buffer.from('fixture-user:fixture-pass').toString('base64'));
      expect(originAuth).toBeUndefined();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('reevaluates NO_PROXY at a redirect, strips origin auth, and preserves refresh headers', async () => {
    let endpointHits = 0;
    let originAuth: string | undefined;
    let forceHeader: string | undefined;
    const endpoint = await listen((req, res) => {
      endpointHits++;
      originAuth = req.headers.authorization;
      forceHeader = req.headers['cache-control'];
      res.end('redirected');
    });
    let proxyHits = 0;
    let proxyAuth: string | undefined;
    const proxy = await listen((req, res) => {
      proxyAuth = req.headers['proxy-authorization'];
      proxyHits++;
      res.writeHead(302, { Location: new URL('/second', endpoint).href }).end('redirect');
    });
    process.env.http_proxy = proxy.href;
    process.env.no_proxy = endpoint.host;
    // A distinct loopback port is intentionally not included in NO_PROXY.
    const first = await listen((_req, res) => res.writeHead(500).end('Unexpected direct route'));
    const result = await fetchHttp(new URL('/first', first).href, {
      headers: { Authorization: 'Bearer fixture-secret', 'Cache-Control': 'no-cache' },
    });
    expect(await result.text()).toBe('redirected');
    expect(proxyHits).toBe(1);
    expect(proxyAuth).toBeUndefined();
    expect(endpointHits).toBe(1);
    expect(originAuth).toBeUndefined();
    expect(forceHeader).toBe('no-cache');
  });

  it('accepts omitted and null signals but does not send a request on a cancelled signal', async () => {
    let hits = 0;
    const endpoint = await listen((_req, res) => {
      hits++;
      res.end('ok');
    });
    expect(await (await fetchHttp(endpoint.href)).text()).toBe('ok');
    expect(await (await fetchHttp(endpoint.href, { signal: null })).text()).toBe('ok');

    const controller = new AbortController();
    controller.abort('not part of the public error');
    await expect(fetchHttp(endpoint.href, { signal: controller.signal })).rejects.toThrow(
      /^HTTP request failed\.$/
    );
    expect(hits).toBe(2);
  });

  it('aborts a stalled response body and allows a fresh request to the same origin', async () => {
    let responseClosed: Promise<unknown> | undefined;
    let hits = 0;
    const endpoint = await listen((_req, res) => {
      if (++hits > 1) {
        res.end('retry');
        return;
      }
      responseClosed = once(res, 'close');
      res.writeHead(200, { 'Content-Length': '2' });
      res.write('x');
    });

    const controller = new AbortController();
    const response = await fetchHttp(endpoint.href, { signal: controller.signal });
    if (!response.body || !responseClosed) throw new Error('Expected a live response body');
    const reader = response.body.getReader();
    try {
      const first = await reader.read();
      expect(first.done).toBe(false);
      expect(Buffer.from(first.value ?? []).toString()).toBe('x');
      const stalled = expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' });
      controller.abort();
      await stalled;
      await responseClosed;
    } finally {
      reader.releaseLock();
    }
    expect(await (await fetchHttp(endpoint.href)).text()).toBe('retry');
    expect(hits).toBe(2);
  });

  it('closes a stalled redirect response without following it for a pinned request', async () => {
    let responseClosed: Promise<unknown> | undefined;
    const paths: Array<string | undefined> = [];
    const endpoint = await listen((req, res) => {
      paths.push(req.url);
      if (req.url !== '/pinned') {
        res.end('unexpected destination');
        return;
      }
      responseClosed = once(res, 'close');
      res.writeHead(302, { Location: '/other', 'Content-Length': '2' });
      res.write('x');
    });

    await expect(fetchHttp(new URL('/pinned', endpoint).href, { rejectRedirects: true }))
      .rejects.toThrow(/^Refusing a redirect for a pinned HTTP request\.$/);
    if (!responseClosed) throw new Error('Expected the redirect response to open');
    await responseClosed;
    expect(paths).toEqual(['/pinned']);
  });

  it('does not fall back after a proxy socket failure; diagnostics contain no credentials', async () => {
    let directHits = 0;
    const endpoint = await listen((_req, res) => { directHits++; res.end('not expected'); });
    const proxy = await listen((req) => req.socket.destroy());
    proxy.username = 'fixture-user';
    proxy.password = 'fixture-pass';
    process.env.ALL_PROXY = proxy.href;
    await expect(fetchHttp(endpoint.href)).rejects.toThrow(
      /^HTTP request through the configured proxy failed\.$/
    );
    expect(directHits).toBe(0);
    process.env.ALL_PROXY = 'socks5://fixture-user:fixture-pass@127.0.0.1:12345';
    await expect(fetchHttp(endpoint.href)).rejects.toThrow(
      /^Unsupported proxy URL scheme; use http:\/\/ or https:\/\/\.$/
    );
    expect(directHits).toBe(0);
  });
});
