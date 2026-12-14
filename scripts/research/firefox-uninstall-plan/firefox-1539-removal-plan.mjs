// Research fixture only. These are synthetic observations, not filesystem
// handles, lock ownership, an uninstall API, or authorization to remove files.
const version = '153.9.0esr';
const provider = 'firefox-mozilla';
const lockResource = 'providers/firefox-mozilla/linux64';
const target = lockResource + '/' + version;
const payload = target + '/firefox';
const marker = target + '/verified-artifact.json';

// Match the current provider's canonical marker for this one fixture. A
// production reader would still need bounded, no-follow descriptor access.
const receipt = JSON.stringify({
  schemaVersion: 1,
  provider,
  version,
  buildId: '20261202012535',
  platform: 'linux64',
  locale: 'en-US',
  sha256: '59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99',
});

const expected = Object.freeze([
  ['.', 'directory'],
  ['providers', 'directory'],
  ['providers/firefox-mozilla', 'directory'],
  [lockResource, 'directory'],
  [target, 'directory'],
  [payload, 'directory'],
  [marker, 'file'],
]);
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

function inspect(read, path, kind, uid) {
  const item = read(path);
  if (!item || item.kind !== kind || item.uid !== uid ||
      !positiveInteger(item.device) || !positiveInteger(item.inode) ||
      !positiveInteger(item.mount) || !positiveInteger(item.changeToken) ||
      item.mode !== (kind === 'directory' ? 0o700 : 0o400) ||
      (kind === 'file' && item.links !== 1)) {
    throw new Error('Uncertain fixture identity');
  }
  if (kind === 'file' && item.bytes !== receipt) throw new Error('Mismatched fixture receipt');
  return [item.device, item.inode, item.mount, item.changeToken];
}

function observe(read, uid) {
  const seen = new Set();
  const snapshots = [];
  for (const [path, kind] of expected) {
    const identity = inspect(read, path, kind, uid);
    const [device, inode, mount] = identity;
    const key = device + ':' + inode;
    if (seen.has(key) || (snapshots.length && (
      device !== snapshots[0][0] || mount !== snapshots[0][2]
    ))) throw new Error('Uncertain fixture identity');
    seen.add(key);
    snapshots.push(identity);
  }
  return snapshots;
}

/** Model two reads without acquiring a lock or accessing a real filesystem. */
export function planFirefoxRemovalFixture(request, read) {
  if (request?.platform !== 'linux' || request.arch !== 'x64' ||
      request.provider !== provider || request.selector !== version ||
      !positiveInteger(request.uid)) {
    throw new Error('Fixture requires Firefox 153.9.0esr on non-root Linux x64');
  }
  const uid = request.uid;
  const before = observe(read, uid);
  const after = observe(read, uid);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error('Fixture identity changed between observations');
  }
  return Object.freeze({
    kind: 'read-only-synthetic-plan',
    selector: version,
    receipt: marker,
    target,
    lockResource,
  });
}
