ObjC.import('Foundation');
ObjC.bindFunction('calloc', ['void *', ['unsigned long', 'unsigned long']]);
ObjC.bindFunction('free', ['void', ['void *']]);
ObjC.bindFunction('memset', ['void *', ['void *', 'int', 'unsigned long']]);
ObjC.bindFunction('getuid', ['unsigned int', []]);
ObjC.bindFunction('geteuid', ['unsigned int', []]);
ObjC.bindFunction('filesec_init', ['void *', []]);
ObjC.bindFunction('filesec_free', ['void', ['void *']]);
ObjC.bindFunction('fstatx_np', ['int', ['int', 'void *', 'void *']]);
ObjC.bindFunction('filesec_query_property', ['int', ['void *', 'int', 'void *']]);
ObjC.bindFunction('openat', ['int', ['int', 'char *', 'int']]);
ObjC.bindFunction('close', ['int', ['int']]);
ObjC.bindFunction('renameatx_np', ['int', ['int', 'char *', 'int', 'char *', 'unsigned int']]);

// This staging fixture is intentionally not a general CLI entry point.
// fd 3: private synthetic anchor, fd 4: expected held preview, fd 5: expected held stage.
// No destination, path, command, identity, or key is accepted from stdin or argv.
const directoryOpen = 0x01100100; // O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW
const fileOpen = 0x01000104; // O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK
const stageName = 'stage-m70';
const finalName = 'chromium-70.0.3538.0-r587811';
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const held = [];
const uid = $.getuid();
function need(ok, reason) { if (!ok) throw Error(reason); }
function encoded(ptr, length) {
  return ObjC.unwrap($.NSData.dataWithBytesLength(ptr, length).base64EncodedStringWithOptions(0));
}
function bytes(ptr, count) {
  const data = encoded(ptr, count);
  need(typeof data === 'string' && data.length === Math.ceil(count / 3) * 4 &&
       /^[A-Za-z0-9+/]+={0,2}$/.test(data), 'invalid ABI bytes');
  let value = 0, bits = 0;
  const out = [];
  for (const c of data) {
    if (c === '=') break;
    value = (value << 6) | alphabet.indexOf(c);
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 255); }
  }
  need(out.length === count, 'invalid ABI length');
  return out;
}
function inside(parent, name, flags) {
  const fd = $.openat(parent, name, flags);
  need(Number.isSafeInteger(fd) && fd >= 6, 'fixed member refused: ' + name);
  held.push(fd);
  return fd;
}
function inspect(fd, mode) {
  const stat = $.calloc(1, 144);
  const flag = $.calloc(1, 4);
  const sec = $.filesec_init();
  try {
    need(stat && flag && sec, 'ABI allocation refused');
    need($.fstatx_np(fd, stat, sec) === 0, 'bad descriptor');
    const b = bytes(stat, 20);
    // The SDK companion must agree: dev at 0, mode at 4, nlink at 6,
    // uint64 inode at 8 and uint32 UID at 16. Never round an inode through JS Number.
    const device = b.slice(0, 4).join(',');
    const inode = b.slice(8, 16).join(',');
    const owner = (b[16] | (b[17] << 8) | (b[18] << 16) | (b[19] << 24)) >>> 0;
    need(owner === uid && (b[4] | (b[5] << 8)) === mode &&
         b.slice(8, 16).some(x => x !== 0), 'owner, mode, or inode refused');
    if (mode === 0x8180) need(b[6] === 1 && b[7] === 0, 'linked marker refused');
    $.memset(flag, 255, 4);
    need($.filesec_query_property(sec, 5, flag) === 0 &&
         encoded(flag, 4) === 'AAAAAA==', 'extended or unknown ACL refused');
    return { device, inode };
  } finally {
    if (sec) $.filesec_free(sec);
    if (flag) $.free(flag);
    if (stat) $.free(stat);
  }
}
function same(a, b) { return a.device === b.device && a.inode === b.inode; }
function marker(parent, name, base64, length) {
  const fd = inside(parent, name, fileOpen);
  const id = inspect(fd, 0x8180);
  const handle = $.NSFileHandle.alloc.initWithFileDescriptorCloseOnDealloc(fd, false);
  const data = handle.readDataOfLength(length + 1);
  need(ObjC.unwrap(data.base64EncodedStringWithOptions(0)) === base64,
       'inert marker mismatch: ' + name);
  return id;
}
function commit() {
  need(uid > 0 && uid === $.geteuid(), 'ordinary uid required');
  const anchor = inspect(3, 0x41c0);
  const previewFd = inside(3, 'preview', directoryOpen);
  const ordinaryFd = inside(3, 'ordinary', directoryOpen);
  const preview = inspect(previewFd, 0x41c0);
  const ordinary = inspect(ordinaryFd, 0x41c0);
  const stageFd = inside(previewFd, stageName, directoryOpen);
  const stage = inspect(stageFd, 0x41c0);
  need(same(preview, inspect(4, 0x41c0)) && same(stage, inspect(5, 0x41c0)),
       'held preview or stage mismatch');
  const roots = [anchor, preview, ordinary, stage];
  need(roots.every(r => r.device === anchor.device) &&
       roots.every((r, i) => roots.slice(0, i).every(prior => !same(r, prior))),
       'same-mount siblings and distinct identities required');
  const payload = marker(stageFd, 'payload', 'aW5lcnQtbTcwCg==', 10);
  const receipt = marker(stageFd, 'receipt', 'cjU4NzgxMQo=', 8);
  need(!same(payload, receipt) && payload.device === anchor.device &&
       receipt.device === anchor.device, 'marker identity refused');
  // A one-shot name re-open detects observable substitution before the only write.
  const recheck = inside(previewFd, stageName, directoryOpen);
  need(same(stage, inspect(recheck, 0x41c0)), 'staged entry changed');
  need($.renameatx_np(previewFd, stageName, previewFd, finalName, 4) === 0,
       'atomic no-replace commit refused');
  return 'inert M70 pair committed';
}
try { commit(); } finally {
  for (let i = held.length - 1; i >= 0; i--) $.close(held[i]);
}
