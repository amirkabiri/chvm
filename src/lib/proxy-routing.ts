type ProxyEnvironment = Readonly<Record<string, string | undefined>>;

function envValue(env: ProxyEnvironment, key: string): string | undefined {
  return env[key.toLowerCase()]?.trim() || env[key]?.trim() || undefined;
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, '');
}

function matchesNoProxy(url: URL, list: string): boolean {
  const hostname = normalizeHost(url.hostname);
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return list.split(/[\s,]+/).some(part => {
    if (part === '*') return true;
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(part);
    const hostPattern = match?.[1];
    const patternPort = match?.[2];
    if (hostPattern === undefined || (patternPort && patternPort !== port)) return false;
    const pattern = normalizeHost(hostPattern);
    if (pattern.startsWith('*.') || pattern.startsWith('.')) {
      const suffix = pattern.replace(/^\*?\./, '');
      return Boolean(suffix) &&
        (hostname === suffix || hostname.endsWith(`.${suffix}`));
    }
    return hostname === pattern;
  });
}

export function selectProxy(
  url: URL,
  env: ProxyEnvironment
): string | undefined {
  if (matchesNoProxy(url, envValue(env, 'NO_PROXY') ?? '')) return;
  const key = url.protocol === 'https:' ? 'HTTPS_PROXY' : 'HTTP_PROXY';
  return envValue(env, key) ?? envValue(env, 'ALL_PROXY');
}
