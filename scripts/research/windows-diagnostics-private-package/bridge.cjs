'use strict';
// This module only ships in a private offline research tarball.
const fs = require('node:fs');
const p = require('node:path');
const cp = require('node:child_process');
const { createHash } = require('node:crypto');
const IDENTITY = null; /* CHVM_INJECT_EXACT_NATIVE_IDENTITY */
const status = side => ({ available:false, reason:side });
const rejected = side => ({ queued:false, reason:side });
const supports = (platform, arch) => platform === 'win32' && arch === 'x64';
const executable = p.join(__dirname, 'history-win-x64.exe');

function candidate() {
  if (!IDENTITY) return status('no-helper');
  try {
    const st = fs.lstatSync(executable);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size !== IDENTITY.size)
      return status('untrusted-helper');
    if (p.relative(__dirname, fs.realpathSync.native(executable)).toLowerCase() !== 'history-win-x64.exe')
      return status('untrusted-helper');
    const fd = fs.openSync(executable, 'r');
    let hashed;
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== st.ino || opened.dev !== st.dev ||
          opened.size !== IDENTITY.size) return status('untrusted-helper');
      const hash = createHash('sha256');
      const buf = Buffer.alloc(32 * 1024);
      let read = 0;
      while (read < IDENTITY.size) {
        const got = fs.readSync(fd, buf, 0, Math.min(buf.length, IDENTITY.size - read), read);
        if (got <= 0) return status('untrusted-helper');
        hash.update(buf.subarray(0, got));
        read += got;
      }
      if (fs.readSync(fd, buf, 0, 1, read) !== 0) return status('untrusted-helper');
      hashed = hash.digest('hex');
    } finally {
      fs.closeSync(fd);
    }
    const after = fs.lstatSync(executable);
    if (after.dev !== st.dev || after.ino !== st.ino || after.nlink !== 1 || after.size !== IDENTITY.size ||
        hashed !== IDENTITY.sha256) return status('untrusted-helper');
    return {available:true};
  } catch {
    return status('untrusted-helper');
  }
}

function helperEnvironment() {
  // Do not copy the caller's command, profile variables, or tokens to the proof helper.
  const systemRoot = process.env.SystemRoot;
  return systemRoot ? { SystemRoot: systemRoot } : {};
}

function invoke(bytes) {
  if (!supports(process.platform, process.arch)) return status('unsupported-host');
  if (Object.hasOwn(process.env, 'CHVM_HOME')) return status('unsupported-home');
  if (!Buffer.isBuffer(bytes) || bytes.length !== 10) return status('bad-frame');
  const admitted = candidate();
  if (!admitted.available) return admitted;
  const result = cp.spawnSync(executable, [], {
    input:bytes, timeout:2400, maxBuffer:256, windowsHide:true, shell:false, env:helperEnvironment(),
  });
  if (result.error || result.status !== 0 || result.signal !== null ||
      !Buffer.isBuffer(result.stdout) || result.stdout.length !== 45 ||
      !result.stderr || result.stderr.length !== 0 ||
      result.stdout[0] !== 67 || result.stdout[1] !== 72 || result.stdout[2] !== 1 ||
      result.stdout[3] > 4 || result.stdout[4] > 8 ||
      (result.stdout[3] !== 0 && result.stdout[4] !== 0) ||
      result.stdout.subarray(5 + 5 * result.stdout[4]).some(Boolean))
    return status('helper-failed');
  return {available:true, reply:result.stdout};
}

function exactWrite(frame) {
  if (!Buffer.isBuffer(frame) || frame.length !== 10 || frame[0] !== 67 ||
      frame[1] !== 72 || frame[2] !== 1 || frame[3] !== 2 || frame[9] !== 0) return false;
  const command=frame[4], outcome=frame[5], elapsed=frame.readUInt16LE(6), error=frame[8];
  return (command===1 || command===2) && elapsed<=3000 &&
    ((outcome===0 && error===0) || (outcome===1 && (error===1 || error===2)));
}

function handoff(frame) {
  if (!supports(process.platform,process.arch)) return rejected('unsupported-host');
  if (Object.hasOwn(process.env,'CHVM_HOME')) return rejected('unsupported-home');
  if (!exactWrite(frame)) return rejected('bad-frame');
  const admitted = candidate();
  if (!admitted.available) return rejected(admitted.reason);
  let worker;
  try {
    worker = cp.spawn(executable, [], {
      detached:true, windowsHide:true, shell:false,
      stdio:['pipe','pipe','ignore'], env:helperEnvironment(),
    });
  } catch {
    return rejected('spawn-failed');
  }
  worker.on('error',()=>{});
  const {stdin,stdout}=worker;
  if (!stdin || !stdout || typeof stdout.unref!=='function') {
    stdin?.destroy();
    stdout?.destroy();
    worker.unref();
    return rejected('pipe-unavailable');
  }
  // Keep only the fixed request pipe live long enough to hand its bytes to
  // the OS, then close it. Never wait for the child to open or write storage.
  const flushBudget=setTimeout(()=>stdin.destroy(),100);
  flushBudget.unref();
  stdin.on('error',()=>{});
  stdin.once('close',()=>clearTimeout(flushBudget));
  stdin.once('finish',()=>{
    clearTimeout(flushBudget);
    stdin.destroy();
  });
  stdout.on('error',()=>{});
  stdout.resume(); // Replies are not rendered, forwarded, or awaited.
  stdout.unref();
  worker.unref();
  stdin.end(frame);
  return {queued:true}; // This is not a durable-write acknowledgement.
}

module.exports = Object.freeze({ identity: IDENTITY && Object.freeze(IDENTITY), invoke, supports, handoff });
