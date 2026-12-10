import { pathToFileURL } from 'node:url';

const github = 'https://api.github.com/repos/amirkabiri/chvm/releases/tags/';
const githubRelease = 'https://github.com/amirkabiri/chvm/releases/tag/';
const npm = 'https://registry.npmjs.org/chvm/';
const sentry = 'https://us.sentry.io/api/0/organizations/';
const stable = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
const sri = /^sha512-[A-Za-z0-9+/]{86}==$/;
const slug = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

// Only already published versions whose protected source-map jobs succeeded.
const historical = [
  ['1.14.0', 'sha512-06tfrMslT2qUmaonuTszpZTig744Q59KSF7t/iemty3f2x8KhoAydR4fFQjd15nhOD72jL79Zm/2tvIwNmRFgA=='],
  ['1.15.0', 'sha512-1VnIo3QT0W7d6olKeRLr5qmxL/2pLxjAuzL7QG4cEAsrcW+DbTZRkDV/1DfEB/6kpA2O2VZbYvvk35q5IYgP2A=='],
  ['1.16.0', 'sha512-zr2BCXxYhh+DgPYsyxXhoF68hQrzW8Gio9yvImzPhs71vWvm0f5+FgNsSRJf1cTvYACK8p3HOQ/tMiLNn/RtEw=='],
  ['1.16.1', 'sha512-gd69I//wOVQlwz+v8TuiVk6TFQMlqd329JVjQQPdkj26R3ttiQ38vtLKVCf9qd9lp67B0P5lkvcSmVxYZLgWJw=='],
];

function dateIsValid(value) {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

async function request(fetcher, label, url, { method = 'GET', token, body, statuses = [200] } = {}) {
  const headers = { Accept: 'application/json', 'User-Agent': 'chvm-release-record' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetcher(url, {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(label + ' connection failed.');
  }
  if (!statuses.includes(response.status)) {
    await response.body?.cancel().catch(() => {});
    throw new Error(label + ' failed (HTTP ' + response.status + ').');
  }
  if (response.status === 404 || method !== 'GET') {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  try {
    return await response.json();
  } catch {
    throw new Error(label + ' did not return valid JSON.');
  }
}

export async function verifyPublished(version, integrity, fetcher = fetch, githubToken) {
  if (typeof version !== 'string' || !stable.test(version) ||
      typeof integrity !== 'string' || !sri.test(integrity)) {
    throw new Error('Missing or invalid stable release evidence.');
  }
  const tag = 'v' + version;
  const url = githubRelease + tag;
  const [gh, pkg] = await Promise.all([
    request(fetcher, 'GitHub release check', github + tag, { token: githubToken }),
    request(fetcher, 'npm release check', npm + version),
  ]);
  if (gh?.tag_name !== tag || gh.draft !== false || gh.prerelease !== false ||
      gh.html_url !== url || !dateIsValid(gh.published_at)) {
    throw new Error('GitHub did not confirm the public stable release.');
  }
  if (pkg?.name !== 'chvm' || pkg.version !== version || pkg.dist?.integrity !== integrity ||
      pkg.dist?.tarball !== npm + '-/chvm-' + version + '.tgz') {
    throw new Error('npm did not confirm the expected release integrity.');
  }
  return { version: 'chvm@' + version, url, dateReleased: gh.published_at };
}

export async function recordRelease({ org, project, token, version, integrity, githubToken }, fetcher = fetch) {
  if (typeof org !== 'string' || !slug.test(org) || typeof project !== 'string' ||
      !slug.test(project) || typeof token !== 'string' || !token || /\s/.test(token)) {
    throw new Error('Configure the existing Sentry organization, project, and environment token.');
  }
  const release = await verifyPublished(version, integrity, fetcher, githubToken);
  const collection = sentry + encodeURIComponent(org) + '/releases/';
  const detail = collection + encodeURIComponent(release.version) + '/';
  const read = () => request(fetcher, 'Sentry release lookup', detail, { token, statuses: [200, 404] });
  const linked = row => row?.version === release.version &&
    Array.isArray(row.projects) && row.projects.some(item => item?.slug === project);

  let row = await read();
  if (row !== null && row.version !== release.version) {
    throw new Error('Sentry returned a different release identifier.');
  }
  if (!linked(row)) {
    await request(fetcher, 'Sentry release creation', collection, {
      token, method: 'POST', statuses: [201, 208], body: { ...release, projects: [project] },
    });
    row = await read();
  }
  if (!linked(row)) throw new Error('Sentry did not confirm the configured project on the release.');
  if (row.dateReleased === null) {
    await request(fetcher, 'Sentry release finalization', detail, {
      token, method: 'PUT', body: { dateReleased: release.dateReleased },
    });
    row = await read();
  }
  if (!linked(row) || !dateIsValid(row.dateReleased)) {
    throw new Error('Sentry did not confirm a released version for the configured project.');
  }
  return release.version;
}

async function main() {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !['published', 'backfill'].includes(mode)) {
    throw new Error('Choose the protected published or fixed backfill mode.');
  }
  const { SENTRY_ORG: org, SENTRY_PROJECT: project, SENTRY_AUTH_TOKEN: token,
    CHVM_RELEASE_VERSION: current, CHVM_RELEASE_INTEGRITY: currentIntegrity,
    CHVM_GITHUB_RELEASE_TOKEN: githubToken } = process.env;
  if (!githubToken || /\s/.test(githubToken)) throw new Error('Missing GitHub release lookup credential.');
  const targets = mode === 'backfill' ? historical : [[current, currentIntegrity]];
  for (const [version, integrity] of targets) {
    const name = await recordRelease({ org, project, token, version, integrity, githubToken });
    console.log('Verified Sentry release record: ' + name);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
