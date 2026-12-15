import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const uid = process.getuid();
assert.ok(uid > 0 && uid === process.geteuid());
const scratch = realpathSync(process.cwd());
assert.match(basename(scratch), /^chvm-inert-acl\.[A-Za-z0-9]{8}$/);
assert.deepEqual(process.argv.slice(2), []);
const size = 144;
const abi = JSON.parse(execFileSync(join(scratch, 'measure-abi'), [], {
  encoding: 'utf8', timeout: 3000, maxBuffer: 1024, env: { LC_ALL: 'C' },
}));
assert.deepEqual(abi, { statSize: size, acl: 5, mode: 4, privateDirectory: 0x41c0, enoent: 2, ebadf: 9 });
const signed = '/usr/bin/osascript';
assert.equal(realpathSync(signed), signed);
assert.ok(lstatSync(signed).isFile());
execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R=anchor apple', signed], {
  timeout: 10000, env: { HOME: scratch, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
});

const script = String.raw`
ObjC.import('Foundation');
ObjC.bindFunction('calloc', ['void *', ['unsigned long', 'unsigned long']]);
ObjC.bindFunction('free', ['void', ['void *']]);
ObjC.bindFunction('memset', ['void *', ['void *', 'int', 'unsigned long']]);
ObjC.bindFunction('memcmp', ['int', ['void *', 'void *', 'unsigned long']]);
ObjC.bindFunction('filesec_init', ['void *', []]);
ObjC.bindFunction('filesec_free', ['void', ['void *']]);
ObjC.bindFunction('fstatx_np', ['int', ['int', 'void *', 'void *']]);
ObjC.bindFunction('filesec_get_property', ['int', ['void *', 'int', 'void *']]);
ObjC.bindFunction('filesec_query_property', ['int', ['void *', 'int', 'void *']]);

function need(ok, why) { if (!ok) throw Error(why); }
function bytes(base64, length) {
  const object = $.NSData.alloc.initWithBase64EncodedStringOptions(base64, 0);
  need(object.length === length, 'ABI reference invalid');
  return object;
}
// Fixed values independently measured by the runner SDK. Never interpolate source.
const expectedMode = bytes('wEE=', 2);        // little-endian S_IFDIR | 0700
const absentACL = bytes('AAAAAA==', 4); // SDK int 0
const presentACL = bytes('AQAAAA==', 4); // SDK int 1
const statBuf = $.calloc(1, 144);
const modeBuf = $.calloc(1, 2);
const aclFlag = $.calloc(1, 4);
need(statBuf && modeBuf && aclFlag, 'ABI allocation refused');

function inspect(fd, label) {
  const fileSec = $.filesec_init();
  need(fileSec, 'filesec allocation refused');
  try {
    const result = $.fstatx_np(fd, statBuf, fileSec);
    if (fd === -1) {
      need(result === -1,
           'invalid descriptor ABI refused');
      return;
    }
    need(result === 0, label + ' descriptor unreadable');
    $.memset(modeBuf, 0, 2);
    need($.filesec_get_property(fileSec, 4, modeBuf) === 0 &&
         $.memcmp(modeBuf, expectedMode.bytes, 2) === 0, label + ' mode refused');
    // A successful native query must explicitly write zero to the checked out-parameter.
    $.memset(aclFlag, 255, 4);
    const resultAcl = $.filesec_query_property(fileSec, 5, aclFlag);
    if (resultAcl === 0 && $.memcmp(aclFlag, presentACL.bytes, 4) === 0) {
      throw Error(label + ' extended ACL refused');
    }
    need(resultAcl === 0 && $.memcmp(aclFlag, absentACL.bytes, 4) === 0,
         label + ' unknown ACL outcome refused');
  } finally {
    $.filesec_free(fileSec);
  }
}

function qualify() {
  try {
    inspect(-1, 'ABI control');
    inspect(3, 'preview');
    inspect(4, 'stage');
    const handle = $.NSFileHandle.alloc.initWithFileDescriptorCloseOnDealloc(5, false);
    const value = handle.readDataOfLength(32);
    const text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(value, $.NSUTF8StringEncoding));
    need(text === 'ordinary sentinel\n', 'ordinary descriptor bytes refused');
    return 'inherited ACL admission verified';
  } finally {
    $.free(aclFlag);
    $.free(modeBuf);
    $.free(statBuf);
  }
}
qualify();
`;

const gen = { encoding: 'utf8', timeout: 8000, maxBuffer: 8192,
  env: { HOME: scratch, PATH: '/usr/bin:/bin', LC_ALL: 'C' } };
const ordinary = 'ordinary/sentinel';
mkdirSync('ordinary', { mode: 0o700 });
writeFileSync(ordinary, 'ordinary sentinel\n', { mode: 0o600, flag: 'wx' });
const read = constants.O_RDONLY | constants.O_NOFOLLOW;
const file = openSync(ordinary, read);
const initial = lstatSync(ordinary);
const user = execFileSync('/usr/bin/id', ['-un'], gen).trim();
assert.match(user, /^[a-zA-Z0-9_.-]{1,32}$/);

function dir(name, permissions = 0o700) {
  mkdirSync(name, { mode: permissions });
  // umask is intentionally restrictive. Set the unsafe test mode explicitly below.
  const st = lstatSync(name);
  assert.ok(st.isDirectory() && st.uid === uid);
  return st;
}
function addAcl(name) {
  execFileSync('/bin/chmod', ['+a', 'user:' + user + ' allow list,search', name], gen);
  assert.equal(lstatSync(name).mode & 0o7777, 0o700);
}
function same(stat, next) {
  assert.equal(next.dev, stat.dev);
  assert.equal(next.ino, stat.ino);
  assert.equal(next.mode, stat.mode);
}

function trial(label, test, error) {
  const preview = label + '-preview';
  const stage = join(preview, 'stage');
  dir(preview);
  dir(stage);
  if (test === 'previewACL') addAcl(preview);
  if (test === 'stageACL') addAcl(stage);
  if (test === 'stageMode') execFileSync('/bin/chmod', ['750', stage], gen);
  const beforePreview = lstatSync(preview);
  const beforeStage = lstatSync(stage);
  assert.equal(beforePreview.dev, beforeStage.dev);
  assert.notEqual(beforePreview.ino, beforeStage.ino);
  const fdPreview = openSync(preview, read | constants.O_DIRECTORY);
  const fdStage = openSync(stage, read | constants.O_DIRECTORY);
  // Separate open of the same ordinary marker prevents retained file-offset sharing.
  const fdSentinel = openSync(ordinary, read);
  try {
    same(beforePreview, fstatSync(fdPreview));
    same(beforeStage, fstatSync(fdStage));
    same(initial, fstatSync(fdSentinel));
    assert.equal(dirname(stage), preview);
    const r = spawnSync(signed, ['-l', 'JavaScript', '-'], {
      ...gen, input: script, stdio: ['pipe', 'pipe', 'pipe', fdPreview,
        test === 'wrongFD' ? fdSentinel : fdStage, fdSentinel],
    });
    assert.ifError(r.error);
    assert.equal(r.signal, null);
    const knownReasons = ['ABI reference invalid', 'ABI allocation refused', 'invalid descriptor ABI refused',
      'filesec allocation refused', 'preview descriptor unreadable', 'stage descriptor unreadable',
      'preview mode refused', 'stage mode refused', 'preview extended ACL refused', 'stage extended ACL refused',
      'preview unknown ACL outcome refused', 'stage unknown ACL outcome refused', 'ordinary descriptor bytes refused'];
    const reason = knownReasons.find(value => r.stderr.includes(value)) ?? 'unclassified interpreter return';
    if (error) {
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(error), 'unexpected refusal reason: ' + reason);
      assert.equal(r.stdout.trim(), '');
    } else {
      assert.equal(r.status, 0, 'valid descriptor pair refused: ' + reason);
      assert.equal(r.stdout.trim(), 'inherited ACL admission verified');
      assert.equal(r.stderr.trim(), '');
    }
    same(beforePreview, lstatSync(preview));
    same(beforeStage, lstatSync(stage));
    same(initial, lstatSync(ordinary));
    assert.equal(readFileSync(ordinary, 'utf8'), 'ordinary sentinel\n');
  } finally { closeSync(fdSentinel); closeSync(fdStage); closeSync(fdPreview); }
}
try {
  trial('clean');
  trial('preview-extended', 'previewACL', 'preview extended ACL refused');
  trial('stage-extended', 'stageACL', 'stage extended ACL refused');
  trial('wrong-descriptor', 'wrongFD', 'stage mode refused');
  trial('unsafe-mode', 'stageMode', 'stage mode refused');
  same(initial, fstatSync(file));
} finally { closeSync(file); }
console.log('Apple-signed osascript: explicit descriptor ACL absence; 0700 extended ACL, wrong FD and unsafe mode refused; ordinary scratch unchanged.');
