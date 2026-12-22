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
const phases = new Set();
const diagnostics = $.NSFileHandle.alloc.initWithFileDescriptorCloseOnDealloc(6, false);
function trace(name) {
  if (phases.has(name)) return;
  phases.add(name);
  diagnostics.writeData($("phase:" + name + "\\n").dataUsingEncoding($.NSUTF8StringEncoding));
}
trace('loaded');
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

ObjC.bindFunction('fstatat', ['int', ['int', 'char *', 'void *', 'int']]);
ObjC.bindFunction('readlinkat', ['long', ['int', 'char *', 'void *', 'unsigned long']]);
ObjC.bindFunction('CC_SHA256_Init', ['int', ['void *']]);
ObjC.bindFunction('CC_SHA256_Update', ['int', ['void *', 'void *', 'unsigned int']]);
ObjC.bindFunction('CC_SHA256_Final', ['int', ['void *', 'void *']]);

const packed = {"chrome-mac":["directory",448,0,""],"chrome-mac/Chromium.app":["directory",448,0,""],"chrome-mac/Chromium.app/Contents":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Info.plist":["file",420,9318,"0a4f82a4bf261783ec3ab8a5f5a16964942ac00e9cc2e856970c0bcb70992e24"],"chrome-mac/Chromium.app/Contents/MacOS":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/MacOS/Chromium":["file",493,9124,"9132311d8f1a95998692f1b983c08ac3d2a01a888aadb276f6e80aeaf2769b80"],"chrome-mac/Chromium.app/Contents/PkgInfo":["file",420,8,"c03e793ff8a6b3a8ba2d0bfb36e24c527396ec58b8d246538f1e53651d70c66e"],"chrome-mac/Chromium.app/Contents/Resources":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/am.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/am.lproj/InfoPlist.strings":["file",420,1039,"94327cfafe293a12a1166bccfd3b97ac7d2f548e1ff1c22c7127f3c93dec0e70"],"chrome-mac/Chromium.app/Contents/Resources/app.icns":["file",420,111762,"1031932a563e18ac6cb9818b3d11b7264adee7ad388f886449d92e12b214b84f"],"chrome-mac/Chromium.app/Contents/Resources/ar.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/ar.lproj/InfoPlist.strings":["file",420,1185,"e1f2394ca62ecb7d187ea5ba6b8a58a6820b93f963c97c58633af4712603487f"],"chrome-mac/Chromium.app/Contents/Resources/bg.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/bg.lproj/InfoPlist.strings":["file",420,1041,"f5b9fa6beea42af4b145d4b586699ac07c057c30ff7f0d64053c2f72c14cc4b0"],"chrome-mac/Chromium.app/Contents/Resources/bn.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/bn.lproj/InfoPlist.strings":["file",420,1317,"826366c6c059ffba18615432f9fa7e9645e2612cbce5fa187abee65cebeefa75"],"chrome-mac/Chromium.app/Contents/Resources/ca.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/ca.lproj/InfoPlist.strings":["file",420,693,"c1711315beabbc6c3c5ccc6dd4032df7da6ab8c1e09682441ed51957ffcd0f6e"],"chrome-mac/Chromium.app/Contents/Resources/cs.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/cs.lproj/InfoPlist.strings":["file",420,743,"352407f8cdaac2f0ce5120101388d68ef9a8a6e76a4f28b60720338a99bde768"],"chrome-mac/Chromium.app/Contents/Resources/da.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/da.lproj/InfoPlist.strings":["file",420,657,"8ae75f2175cfa7f887b445ed899de6642528a4b6636da956c6a461af56fa5710"],"chrome-mac/Chromium.app/Contents/Resources/de.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/de.lproj/InfoPlist.strings":["file",420,679,"9df169628775b13f7db0943b8eaeb6383f7aa61cfa8565d89f66ecaf1bb683ae"],"chrome-mac/Chromium.app/Contents/Resources/document.icns":["file",420,97120,"603d151c88afa3ef11ee8c9e84423a74c04329122bb70402e8ef2dcb955dd2af"],"chrome-mac/Chromium.app/Contents/Resources/el.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/el.lproj/InfoPlist.strings":["file",420,1181,"98db840e7b62be11ac00e07f93d06756525725f565886ea1df017db75baec198"],"chrome-mac/Chromium.app/Contents/Resources/en.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/en.lproj/InfoPlist.strings":["file",420,679,"3a4c5ccea1dd8dfcc44c165e0a053f3d6d81b0f9d6d86c2e487eda8d9ff6fc77"],"chrome-mac/Chromium.app/Contents/Resources/en_GB.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/en_GB.lproj/InfoPlist.strings":["file",420,679,"3a4c5ccea1dd8dfcc44c165e0a053f3d6d81b0f9d6d86c2e487eda8d9ff6fc77"],"chrome-mac/Chromium.app/Contents/Resources/es.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/es.lproj/InfoPlist.strings":["file",420,745,"a8a3a67fcd9d42d640881fd05b37f85c48916cc4bceb0f6dc05ebfc48ae8f773"],"chrome-mac/Chromium.app/Contents/Resources/es_419.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/es_419.lproj/InfoPlist.strings":["file",420,733,"3a9b34e96f6653011c9ee92d1a5e62ce87ea0fbfb46ec8501f7ae43f98158444"],"chrome-mac/Chromium.app/Contents/Resources/et.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/et.lproj/InfoPlist.strings":["file",420,775,"1f458fa8a76eb49cebcaf1311c361db6e0befed4c11a0a01e2c30ad248367c55"],"chrome-mac/Chromium.app/Contents/Resources/fa.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/fa.lproj/InfoPlist.strings":["file",420,1069,"378c38d4da42112fa9eee2919ba32f10017b15a2db50cfe448a4afe63ae9b2b3"],"chrome-mac/Chromium.app/Contents/Resources/fi.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/fi.lproj/InfoPlist.strings":["file",420,719,"efa07d49ccc20611be579949466524a2e13839f56360f37ee37243be3ff97b0d"],"chrome-mac/Chromium.app/Contents/Resources/fil.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/fil.lproj/InfoPlist.strings":["file",420,791,"a9ffcc45fc30040c4a2c9bd612db0f9d00a97ff3805ed30990e0e4a75409e697"],"chrome-mac/Chromium.app/Contents/Resources/fr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/fr.lproj/InfoPlist.strings":["file",420,897,"e9253798dfbb0fa5a627055a7a4fa99eb3da20673bf7b1f4c89565597a662934"],"chrome-mac/Chromium.app/Contents/Resources/gu.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/gu.lproj/InfoPlist.strings":["file",420,1197,"7481af491158c72ca890a3e2b0c3228b03b9f76818236f42b41bee7605127acf"],"chrome-mac/Chromium.app/Contents/Resources/he.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/he.lproj/InfoPlist.strings":["file",420,783,"6d572264f9446cf7d9cb3e0879ae8dc926192f406286f65e2c2b05efeeb14875"],"chrome-mac/Chromium.app/Contents/Resources/hi.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/hi.lproj/InfoPlist.strings":["file",420,1257,"968f0ea58304327a519bbaead6db1df26b7814eecef84040905288553a46a0d1"],"chrome-mac/Chromium.app/Contents/Resources/hr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/hr.lproj/InfoPlist.strings":["file",420,701,"6eb65cade5c0b98e437958f6e0831ecdd0fc26d3110eb87010d9666b56d284e1"],"chrome-mac/Chromium.app/Contents/Resources/hu.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/hu.lproj/InfoPlist.strings":["file",420,777,"1acfe1b84978ff4a65425d1790f52f3c87faf0818a5ea804e2c15e5e71f5f44c"],"chrome-mac/Chromium.app/Contents/Resources/id.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/id.lproj/InfoPlist.strings":["file",420,701,"84826d9e9afe2a3157ac4831adb6e0ce8f5985b39efe2cdfe68c1eafdc490874"],"chrome-mac/Chromium.app/Contents/Resources/it.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/it.lproj/InfoPlist.strings":["file",420,747,"d4689d0ba5d3367fe115d4139420a483c8366efa70043d703b1d422456f3ecc1"],"chrome-mac/Chromium.app/Contents/Resources/ja.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/ja.lproj/InfoPlist.strings":["file",420,927,"5fa85f7641d25287fdc979427fc1251e5a7344e531fd8173fdc993722d82c7c7"],"chrome-mac/Chromium.app/Contents/Resources/kn.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/kn.lproj/InfoPlist.strings":["file",420,1643,"1dcaaa43c8e3bf6c82ddf2be5d1abd0e0bff8da616e5bf23d74dc07e3f19cdc1"],"chrome-mac/Chromium.app/Contents/Resources/ko.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/ko.lproj/InfoPlist.strings":["file",420,859,"7525ee20e36a502d4205460e925a854d2ed16c786e41758a4e0bcbbfeb264902"],"chrome-mac/Chromium.app/Contents/Resources/lt.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/lt.lproj/InfoPlist.strings":["file",420,905,"5a3cf5281228cb173fc1b3e6d2c09f9499bc7fa89dcf4487c38dd74e6ae9795c"],"chrome-mac/Chromium.app/Contents/Resources/lv.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/lv.lproj/InfoPlist.strings":["file",420,771,"0e5ab949085e028094f0a50a5d6969c1066ef92b7cf8e9cad6da6a331caa6213"],"chrome-mac/Chromium.app/Contents/Resources/ml.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/ml.lproj/InfoPlist.strings":["file",420,1569,"3792ea19334e7846bc3050aa3fb8493428119965207680d480ed99e174553151"],"chrome-mac/Chromium.app/Contents/Resources/mr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/mr.lproj/InfoPlist.strings":["file",420,1257,"583dbd3f05eab426bbd3888b7bc18cb8b61ff92930fcd611b490dab084795e44"],"chrome-mac/Chromium.app/Contents/Resources/ms.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/ms.lproj/InfoPlist.strings":["file",420,751,"954c4822b451b9849c5d298f38095dfc183c64d62fbdd765bde480bc72b6c7d9"],"chrome-mac/Chromium.app/Contents/Resources/nb.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/nb.lproj/InfoPlist.strings":["file",420,675,"410067e3c5002e466c84f3c3a09b19b4b7a72a4856ed772b12d1031921b2a6c4"],"chrome-mac/Chromium.app/Contents/Resources/nl.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/nl.lproj/InfoPlist.strings":["file",420,685,"3c04d909d48ed27e660369d7ba39ad27498fb679c6900dc7469527c714f8709a"],"chrome-mac/Chromium.app/Contents/Resources/org.chromium.Chromium.manifest":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/org.chromium.Chromium.manifest/Contents":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/org.chromium.Chromium.manifest/Contents/Resources":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/org.chromium.Chromium.manifest/Contents/Resources/en.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/org.chromium.Chromium.manifest/Contents/Resources/en.lproj/Localizable.strings":["file",420,129511,"a4acd74dee6feea03ce2d0b958a4023d8e9d60b001250e284bdbe63dfe770637"],"chrome-mac/Chromium.app/Contents/Resources/org.chromium.Chromium.manifest/Contents/Resources/org.chromium.Chromium.manifest":["file",420,71339,"cc243c2cdca89ab8a9885e716c0130807a3b1268d38489467c5dc5644e19e10e"],"chrome-mac/Chromium.app/Contents/Resources/pl.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/pl.lproj/InfoPlist.strings":["file",420,731,"d2a2d1cd7795d9b86002bcb1a42d74567223c9c5aca21b725d4bfde67b81519e"],"chrome-mac/Chromium.app/Contents/Resources/pt_BR.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/pt_BR.lproj/InfoPlist.strings":["file",420,695,"5252ba1584ab791eb5e79fdf522c2f2b491c9f4bb93ce6d2680bb833cbd54630"],"chrome-mac/Chromium.app/Contents/Resources/pt_PT.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/pt_PT.lproj/InfoPlist.strings":["file",420,737,"192cae80b86de496ff67fae4fc1f1158d163f741ab5d6b219fb267aca5ebd48c"],"chrome-mac/Chromium.app/Contents/Resources/ro.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/ro.lproj/InfoPlist.strings":["file",420,725,"37c82a76533f7c0cf51c451bbbf9eee6c6fe6e38d3395fe45ec84c59f779cac0"],"chrome-mac/Chromium.app/Contents/Resources/ru.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/ru.lproj/InfoPlist.strings":["file",420,1029,"af13907f86048e15d51aef509b49bf7a67132e2c8f34e7beee670aedcfdf31c9"],"chrome-mac/Chromium.app/Contents/Resources/scripting.sdef":["file",420,16037,"f7bfb2d6bf17a7498cc59a7d6aa802ced4312b8d59d4b55fa9e9e60c91630948"],"chrome-mac/Chromium.app/Contents/Resources/sk.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/sk.lproj/InfoPlist.strings":["file",420,701,"dbebc4c5c0be6287a14bc6a34d60a13c482eb4c83d48bad879f1149a7c4e97cc"],"chrome-mac/Chromium.app/Contents/Resources/sl.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/sl.lproj/InfoPlist.strings":["file",420,755,"4d5f382a7a6483166fc0472f79dc182546661f2c33cfec9d6db3d3a643da6e9d"],"chrome-mac/Chromium.app/Contents/Resources/sr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/sr.lproj/InfoPlist.strings":["file",420,947,"7bd5eb059023957e5429cee937de5d6ffcd6ac9193455f893fc3c93486ae8b70"],"chrome-mac/Chromium.app/Contents/Resources/sv.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/sv.lproj/InfoPlist.strings":["file",420,699,"b32f1c6597068fc96db9863620a2aa3411b713ca8b7f3ccfde60d47c0fd18a40"],"chrome-mac/Chromium.app/Contents/Resources/sw.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/sw.lproj/InfoPlist.strings":["file",420,697,"e2aef4c618f19c7ce5a5ac1678aef474d926c90642c97d7eae749e4cd03b45ba"],"chrome-mac/Chromium.app/Contents/Resources/ta.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/ta.lproj/InfoPlist.strings":["file",420,1509,"8ad2fdc53f0fae10481981ae32edf4b796f3fd10e76c50759751a5f53b249e8e"],"chrome-mac/Chromium.app/Contents/Resources/te.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/te.lproj/InfoPlist.strings":["file",420,1633,"1f71ba6c87891fcd28a51469ba6993a6324f01268073ec61403a9933de89e9f7"],"chrome-mac/Chromium.app/Contents/Resources/th.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/th.lproj/InfoPlist.strings":["file",420,1283,"049d321ab67937bcf25a3d1ece36fccfbf84c0ab100b0d054cc80e2b7e9367f6"],"chrome-mac/Chromium.app/Contents/Resources/tr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/tr.lproj/InfoPlist.strings":["file",420,795,"8bc837b9f7ddaf4a59eeaa0c07bda3ce1d707847f6f48596b132a5e0cbed74bc"],"chrome-mac/Chromium.app/Contents/Resources/uk.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/uk.lproj/InfoPlist.strings":["file",420,1019,"5e850793c63eecae66b50874d52a63ad0c7a65ad1d05f7de19019798af074f86"],"chrome-mac/Chromium.app/Contents/Resources/vi.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/vi.lproj/InfoPlist.strings":["file",420,885,"6fa94b1867d327a107be0c83fc93359cafa3fc232179dcaa492690bfdf897530"],"chrome-mac/Chromium.app/Contents/Resources/zh_CN.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/zh_CN.lproj/InfoPlist.strings":["file",420,759,"a96ff5e165789979755b624dc79b474a3460a3551d74356754d978aedc448169"],"chrome-mac/Chromium.app/Contents/Resources/zh_TW.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Resources/zh_TW.lproj/InfoPlist.strings":["file",420,665,"5595ca14b4c11518139ba9b6c5e659faf6e8f579180e86ad215fda1bd6503759"],"chrome-mac/Chromium.app/Contents/Versions":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Chromium Framework":["link",0,0,"Versions/Current/Chromium Framework"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Helpers":["link",0,0,"Versions/Current/Helpers"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Internet Plug-Ins":["link",0,0,"Versions/Current/Internet Plug-Ins"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Libraries":["link",0,0,"Versions/Current/Libraries"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Resources":["link",0,0,"Versions/Current/Resources"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Chromium Framework":["file",493,136948580,"8dff900319f3838f9ef428b2759eae6a13e5b95194858512a91ac3f0de95ce90"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Helpers":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Helpers/crashpad_handler":["file",493,489888,"dd1c8d2399d4cad305e39b6af86386fca933b46175b9b1ade0b3ad3963e63917"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Internet Plug-Ins":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Internet Plug-Ins/nacl_irt_x86_64.nexe":["file",493,3868208,"792b8b81c311d9146b24daa4125d4d23f4a6b3b232f08f173b23b9160cd2ccd7"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Libraries":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Libraries/MEIPreload":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Libraries/MEIPreload/manifest.json":["file",420,228,"ea21d2d4338e988e04cc79d66b3fb82273c5dc929928445affcf6cc4b4624e3d"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Libraries/MEIPreload/preloaded_data.pb":["file",420,17116,"100f9451d89fcb3273b4774418c3adcd19209f3efad4915ed8ebcd7ff6a6019f"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Libraries/libEGL.dylib":["file",493,20560,"8546036092614428ef105da521bbed3dad881d1f7fb3f9eed4c124ed4e88d837"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Libraries/libGLESv2.dylib":["file",493,3451832,"48eef88ab5fe1db9dbdfc190bcc51a01fc090fc371e40a615149a178a798c9f1"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Libraries/libswiftshader_libEGL.dylib":["file",493,70564,"1d10cb229577130518cf381cc7c2e23a6176e0f46575164bcff1f0d779ca50a9"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Libraries/libswiftshader_libGLESv2.dylib":["file",493,2383832,"cc0c0cf5a4948a5bc3739e03f3555b584329e9d230e933b4e0ffeb61c4fdd6d6"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/AppMenu.nib":["file",420,9263,"9e448e10ab261c47a56d7d321f6f91234e90b37fcb379f264f1782c4efdfd9b4"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/BookmarkBarFolderWindow.nib":["file",420,7338,"e790f71daac29c3c62426eaceab9f7deb36ca1431e81a617959adbc1674de219"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/DownloadItem.nib":["file",420,10545,"51f2075825a997adcd9836d3cfec715a3c2a458cef404f736a28d0de8f216542"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/DownloadShelf.nib":["file",420,5256,"9953ee8d04a67f4c8eb4406b39c833283c7894d55e737ef16e5fa2804e48429a"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/FindBar.nib":["file",420,4725,"f4e01c95bd9e88341e03ec58a7139c9079873079e4ea68be2f5b604639f0653f"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/HungRendererDialog.nib":["file",420,9708,"529fe5fecdca3863d285c5f721a70c376bf8aa54751202c899699f302bbb059b"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/Info.plist":["file",420,1126,"def621b70cd51ed69cad39a9db23c01687f4de5f3376e6fea4beb4bde08596de"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/InfoBar.nib":["file",420,5683,"2ec0285250b4590a04ffaeea82369e507a57986edbc3b4381bd1091397fdbb95"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/OneClickSigninDialog.nib":["file",420,6089,"a53c9a7b361cd11de4347b1067a51f383bcb165dcc267817d04a591655c3a303"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/SaveAccessoryView.nib":["file",420,4116,"98fb8f42d0b5ca6f90df522ea5436542d0c2acafcc910d0f7d5ffab977cf68b9"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/TaskManager.nib":["file",420,8194,"b823ff669651f7f33f3d8d703c3a2b6fbf50c8fb962d2be7844490618a147179"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/Toolbar.nib":["file",420,6630,"33a232426deb50c846560abf3b0aa028d031ee66183ea27c9ab6c30410d202d0"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/am.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/am.lproj/locale.pak":["file",420,300930,"f2b8ff360d0687c9798f14c36fc66c3a9263be4354a96615689505fd3f8aab03"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/app_mode_loader.app":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/app_mode_loader.app/Contents":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/app_mode_loader.app/Contents/Info.plist":["file",420,1649,"e87ca731799f28b51e3a6eb94593146e1789131e4ce4347a96261e5a88cbe6ad"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/app_mode_loader.app/Contents/MacOS":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/app_mode_loader.app/Contents/MacOS/app_mode_loader":["file",493,6151260,"bb962b17b723048545244d80704a110dfcdbbcb58988249a50be8ce4ccb519de"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/app_mode_loader.app/Contents/PkgInfo":["file",420,8,"82502191c9484b04d685374f9879a0066069c49b8acae7a04b01d38d07e8eca0"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ar.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ar.lproj/locale.pak":["file",420,299962,"436272a10735be8687754b1b436ba1b7b11a8f2a97ca42dc5cf545e4d46798ce"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/bg.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/bg.lproj/locale.pak":["file",420,346022,"c12845c1e6081eb4cb0a28a704ebb7a3365fd7b379a44fd65a3047c3bf58a338"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/bn.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/bn.lproj/locale.pak":["file",420,441659,"9f9031c91413f1a654006d72661b971f020b1a823d5698699d59d4ec44d466b7"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ca.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ca.lproj/locale.pak":["file",420,215404,"65a174971a3990bf2a78c942b0310871bd38d3eeff1eb9cc5dc1725ca7841808"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/chrome_100_percent.pak":["file",420,1062746,"94a46cb0ab2b6e9db1a15805733211bd9ae36438725e4b34271b1d7d4884bf5f"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/chrome_200_percent.pak":["file",420,1555486,"8e976443bfe42c0caa6adf0bfedfbf2ab99a4ef835bd8b19f8c179b0550ed5cb"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/cs.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/cs.lproj/locale.pak":["file",420,218518,"57203f767b8ecfad136ac7acba2ef2c780870d260e3fd99dde831a3db9fe160e"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/da.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/da.lproj/locale.pak":["file",420,196351,"1a580e2d141dd0af15f32b735a96d56f8a000beec9e278bec89e2fb6ac1678fa"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/de.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/de.lproj/locale.pak":["file",420,213573,"cd4a5d8f909fb2ba5c2d06815d59d030808fe24e43ff8f1582525c5586cefc86"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/el.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/el.lproj/locale.pak":["file",420,378533,"f16815174373e195700716f9a356a83b6802f0fdab6cb252718d54dbc0ce23b3"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/en.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/en.lproj/locale.pak":["file",420,178652,"85c8edc52ea0fa6b94924f8130e1a209f41ce1e2ec9354d5561e4465f6e8052b"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/en_GB.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/en_GB.lproj/locale.pak":["file",420,176853,"654d65a1ea6c2955dea4de92afe07103fc33ef44255831892bfe376f7b9b8800"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/es.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/es.lproj/locale.pak":["file",420,215362,"53072c568eaab2520bd1bde80aa08e4d0c1f2c535a1c97558ead3bcc34754b06"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/es_419.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/es_419.lproj/locale.pak":["file",420,211890,"03b366f70efbf9b5c5c718d5ffb9ec99003a74880f286f2c9caa8fb03868abe6"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/et.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/et.lproj/locale.pak":["file",420,192052,"7c96dfc326b7844cf75e8d13fd7ed93bddd1a208bfc1f8dcedd28d068ffe6a11"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/fa.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/fa.lproj/locale.pak":["file",420,303488,"66436bdb59e5a1d9d5bdfc8542ae264398028460515674cc3e5ce335bac503b7"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/fi.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/fi.lproj/locale.pak":["file",420,198534,"45917d6e24ce0218462dcb4c57e1af03f6ec23aafc3d7c170d35c4963edb950c"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/fil.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/fil.lproj/locale.pak":["file",420,218634,"b9d917ddea4323d09124540270f3226458ba0bbcd70ec3a0e2fe9faa335488bf"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/fr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/fr.lproj/locale.pak":["file",420,229721,"2fffd7f6116498e8ef7e9c9d5f930f16ff9c88e19997c5c2ce54b5cead4bd7b7"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/gu.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/gu.lproj/locale.pak":["file",420,419120,"3c7e3d4e065dac8dba64456d58f7755a47716511b96ee8bf4ebca4934137b807"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/he.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/he.lproj/locale.pak":["file",420,255621,"7d6f7a8b4b7db743eb648a3948899dcbecf9a132f70ba18c2f802517070c7785"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/hi.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/hi.lproj/locale.pak":["file",420,435118,"d1920b38324b5e06cdf7911a86c847d0e3a5d3995f139de31c605677fae32066"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/hr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/hr.lproj/locale.pak":["file",420,207236,"cd711eb5b3f5ce3158a161a69d89823decb939d0287895d75b9e81391a8a7533"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/hu.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/hu.lproj/locale.pak":["file",420,226149,"27f5d26e2bb07430b7677f5f962940494a7b78f265720dd76dafe7de710ce6cf"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/icudtl.dat":["file",420,10218000,"6c98bb4ccc3888ad4f94163d1654578442506f04012d5da819445a80bb85636f"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/id.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/id.lproj/locale.pak":["file",420,190651,"d9c609ecd25f9a2b04dfceac8b748681d47f5cdb499164b3206532e6377fe734"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/install.sh":["file",493,5056,"7e9425061f96114ff9075268063aa92b48846d89f476eeda5cd0dd106538a2c0"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/it.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/it.lproj/locale.pak":["file",420,208168,"5663daeab2c503236e5cec8982bb3577b0c6569b987bb7aa43a2ebf00486ccc4"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ja.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ja.lproj/locale.pak":["file",420,256711,"a45f6201d4791fdbc2d67ae28ddbc946957615ee4aa198d1a6e9d415db7f231c"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/kn.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/kn.lproj/locale.pak":["file",420,493984,"15dc2302fee0ea7304c55c416db1485f53b887112cd65421bd2a738e0020cd14"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ko.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ko.lproj/locale.pak":["file",420,215195,"7f294b9a1bb5abffa2cc5e3626a6a09048aadda759578a7b03f7a095eb1f13d1"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/lt.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/lt.lproj/locale.pak":["file",420,222353,"22dfbffdf25f89d5825fffc1616c04c9a9621d318e2dd3bbeefb969d38d07c42"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/lv.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/lv.lproj/locale.pak":["file",420,221851,"28a9f2afbb2a4a8ca500890ba0ab450234ce8d9e4c6f8c19465c95862183d194"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ml.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ml.lproj/locale.pak":["file",420,533345,"5c1a2413bea8267c1fd16d80cffc71e095effadafaac58c6bf70fa3256738325"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/mr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/mr.lproj/locale.pak":["file",420,427561,"16ab4aa0c7611d813cf23e0dadeed3a91fe47dcfcd0411e1957ffda967e433c1"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ms.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ms.lproj/locale.pak":["file",420,197090,"7224a6a0210559103c163a76f4312e9d216a13d51d67e6dde31a2b87b773afdf"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/natives_blob.bin":["file",420,113424,"d37fc2efab0828a41b8226faa3f81d92dfd9b32abb849d1dafad676b5c29e4cd"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/nb.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/nb.lproj/locale.pak":["file",420,193505,"61af0cc4a25841aa291f0d2d85c2885efa49447dc162bf46c03d4b3f3ea018e4"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/nl.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/nl.lproj/locale.pak":["file",420,202539,"7be85a46acf1542f5dc46f8f0f12d8d4ff7d885620497d0d409fdd034662fcb7"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/pl.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/pl.lproj/locale.pak":["file",420,214780,"84dc4058ea24c0bdfce44581f34f85a48a749d5e0eae060e88ad303cf2e1ca46"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/product_logo_32.png":["file",420,1551,"947e3f58da14a171b6d723a9a7f5c42c9c63440fdd1aec0095e305e70e61ec08"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/pt_BR.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/pt_BR.lproj/locale.pak":["file",420,208835,"bec676717f5f6758790df88cefb3de90946daf8bd5f09abb09757746667d698a"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/pt_PT.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/pt_PT.lproj/locale.pak":["file",420,210803,"354b6fb0a45741bd7da0c3b74467ee84a23ad8485999d1f7a699d1d37299986d"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/resources.pak":["file",420,13049339,"752ef9fef7d5a7e699c29d7f4032956ef6bda05b4b8a8e25d4acdc722abaf3f8"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ro.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ro.lproj/locale.pak":["file",420,216955,"144b28cf2c3570adc17fa7795923fa7e839de962fc479d34e5247221d8f2d455"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ru.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ru.lproj/locale.pak":["file",420,331454,"3e9b13f490e0978ed2bd6e032ae5aa7d6eb95b950eaede3b68f7a27ce85e38f3"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sk.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sk.lproj/locale.pak":["file",420,222643,"2bb118cfece1badee41748eabd6ef33db78d8c7cc8c86f13e3d334518220973e"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sl.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sl.lproj/locale.pak":["file",420,207984,"fa94e235651ee10613ec87e597a56c2467870f4faf12080f822059dce6ac79f4"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sr.lproj/locale.pak":["file",420,323835,"e56dc07140579dd305f47c8e8c17bbf347e124fe3d4cddd8ab647c653647033a"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sv.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sv.lproj/locale.pak":["file",420,194819,"617fe0a72bc0c1f41e4658fef3993e116f6857946226fef697a77478ba44e476"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sw.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/sw.lproj/locale.pak":["file",420,200212,"33caf5fc3d16036b792deabf4d9ef47fe1eb9f73f0455eee2b0e7e9a413740ac"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ta.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/ta.lproj/locale.pak":["file",420,502609,"75b7aab4bbe7e47a3d8530dabb36d06f693db5ece9d06b4089faee7562a40f89"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/te.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/te.lproj/locale.pak":["file",420,475427,"015ae11c8cc4d46cb84c1694f80e1b7d1719581b431a08df0757d40432b7eaa2"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/th.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/th.lproj/locale.pak":["file",420,403320,"7a6e1ec797414e8c1de04c307a4456deff6935ca07ee477d00715b8d27d72f39"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/tr.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/tr.lproj/locale.pak":["file",420,209048,"8d62fc03d9f8eb1953a800983769fcdd4d4dc352b6f01d06271cb8d73929bbc4"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/uk.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/uk.lproj/locale.pak":["file",420,338253,"467d5f0522a6a365ad8fe447771d06156f1ca4e2ef787d3a1ffdfda0720607bb"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/v8_context_snapshot.bin":["file",420,1036776,"2757c4887108eb9a9ab3726a9dc7fae0e502fd9aed5886e1d76aaa69c5ba9909"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/vi.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/vi.lproj/locale.pak":["file",420,240033,"03d3f5536d92525231d5e55b4fb804d4904a2173152bddbbcb4561017ac9c914"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/zh_CN.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/zh_CN.lproj/locale.pak":["file",420,180432,"173a6a0630e5e074fb8345fb390148588f7694b34707a9668f49831b912792e1"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/zh_TW.lproj":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/Resources/zh_TW.lproj/locale.pak":["file",420,180449,"9ea93f9f7105ae0da7153becc180f7efc81ed001ac8d6d0805d86258197cec95"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/XPCServices":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/XPCServices/AlertNotificationService.xpc":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/XPCServices/AlertNotificationService.xpc/Contents":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/XPCServices/AlertNotificationService.xpc/Contents/Info.plist":["file",420,1337,"1493ce684541bd1f4b6e41bedac1004677376b598c5a9721542718fc099c4650"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/XPCServices/AlertNotificationService.xpc/Contents/MacOS":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/A/XPCServices/AlertNotificationService.xpc/Contents/MacOS/AlertNotificationService":["file",493,71040,"4eeb5b7aa3a4d223307abbb1b1a91ce44cdad46de196a571048a196e4bf261f2"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/Versions/Current":["link",0,0,"A"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Framework.framework/XPCServices":["link",0,0,"Versions/Current/XPCServices"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Helper.app":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Helper.app/Contents":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Helper.app/Contents/Info.plist":["file",420,1434,"5fe1e75fbb0b2d5ee51100b1274931bdc57810bbde79d73774872c31d6faefe9"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Helper.app/Contents/MacOS":["directory",448,0,""],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Helper.app/Contents/MacOS/Chromium Helper":["file",493,75284,"171b4a94328fb43ba0f6902b6f14a2b45e60c2a5561359f996b14dcfe5e827f9"],"chrome-mac/Chromium.app/Contents/Versions/70.0.3538.0/Chromium Helper.app/Contents/PkgInfo":["file",420,8,"82502191c9484b04d685374f9879a0066069c49b8acae7a04b01d38d07e8eca0"],"manifest-receipt.json":["file",384,247,"be867bbf0315115fb69b18f8bc039970780605150ed55e5d502f301a1a13c2a8"],"payload":["file",384,10,"0c0a8da9d4c123d908c4bbfdc714d9468f7b2bcacd471be669f2d1c3d4df4881"],"receipt":["file",384,8,"3d3653965f71673d81924cee564e19c44fca6473033b70761047b3ffca96a5b5"]};
const expected = Object.create(null);
for (const path of Object.keys(packed)) {
  const parts = path.split('/');
  need(parts.length <= 18 && parts.every(n => n && n !== '.' && n !== '..' &&
       n.length <= 255 && /^[\x20-\x7e]+$/.test(n) && !n.includes('\\')), 'bad compiled inventory name');
  const last = parts.pop(), prefix = parts.join('/');
  if (prefix) need(packed[prefix] && packed[prefix][0] === 'directory', 'bad compiled inventory parent');
  if (!expected[prefix]) expected[prefix] = Object.create(null);
  expected[prefix][last] = packed[path];
}
need(Object.keys(packed).length === 296, 'wrong compiled inventory size');

function memberModeReason(kind, expected, actual) {
  if ((kind !== 'file' && kind !== 'directory' && kind !== 'link') ||
      ![expected, actual].every(mode => Number.isInteger(mode) && mode >= 0 && mode <= 0xffff)) {
    return 'member mode refused';
  }
  const octal = mode => ('000000' + mode.toString(8)).slice(-6);
  return 'member mode refused: ' + kind + ' ' + octal(expected) + ' ' + octal(actual);
}

function atstat(parent, name, fd, row, device) {
  const statBuf = $.calloc(1, 144), aclFlag = $.calloc(1, 4);
  const sec = $.filesec_init();
  try {
    need(statBuf && aclFlag && sec, 'verification ABI allocation refused');
    if (fd === null) need($.fstatat(parent, name, statBuf, 0x20) === 0, 'member name refused');
    else {
      need($.fstatx_np(fd, statBuf, sec) === 0, 'member metadata refused');
      $.memset(aclFlag, 255, 4);
      need($.filesec_query_property(sec, 5, aclFlag) === 0 &&
           encoded(aclFlag, 4) === 'AAAAAA==', 'member ACL refused');
    }
    const b = bytes(statBuf, 104);
    const mode = (b[4] | (b[5] << 8));
    // The local scratch stager creates links under umask 077; ZIP link modes are not applied.
    const want = row[0] === 'file' ? 0x8000 | row[1] : row[0] === 'directory' ? 0x41c0 : 0xa1c0;
    const owner = (b[16] | (b[17] << 8) | (b[18] << 16) | (b[19] << 24)) >>> 0;
    need(owner === uid, 'member owner refused');
    if (mode !== want) need(false, memberModeReason(row[0], want, mode));
    need(b.slice(0, 4).join(',') === device, 'member device refused');
    need(b.slice(8, 16).some(x => x !== 0), 'member inode refused');
    if (row[0] !== 'directory') need(b[6] === 1 && b[7] === 0, 'hardlink refused');
    if (row[0] === 'file') {
      const size = (b[96] | (b[97] << 8) | (b[98] << 16) | (b[99] << 24)) >>> 0;
      need(size === row[2] && b.slice(100, 104).every(n => n === 0), 'member size refused');
    }
    // Exclude atime and directory ctime/mtime, which our lookup or the commit may change.
    return b.slice(0, 24).concat(row[0] === 'directory' ? [] : b.slice(48, 80), row[0] === 'directory' ? [] : b.slice(96, 104)).join(',');
  } finally {
    if (sec) $.filesec_free(sec);
    if (aclFlag) $.free(aclFlag);
    if (statBuf) $.free(statBuf);
  }
}

function member(parent, name, flags, fn) {
  const fd = $.openat(parent, name, flags);
  need(Number.isSafeInteger(fd) && fd >= 6, 'member open refused');
  try { return fn(fd); } finally { need($.close(fd) === 0, 'member close refused'); }
}


function bulkNames(data, count, wanted, seen) {
  const allow = 0xa0000009;
  const required = 0x00000009;
  const u32 = i => (data[i] | data[i+1]<<8 | data[i+2]<<16 | data[i+3]<<24) >>> 0;
  need(Number.isSafeInteger(count) && count >= 1 && count <= Object.keys(wanted).length, 'bulk bad entry count');
  let pos = 0;
  for (let i=0; i<count; i++) {
    need((pos & 7) === 0 && data.length - pos >= 40, 'bulk incomplete record');
    const size = u32(pos);
    need(size >= 40 && (size & 7) === 0 && size <= data.length - pos, 'bulk bad record size');
    const mask = u32(pos+4);
    need((mask & ~allow) === 0 && (mask & required) === required &&
      [pos+8,pos+12,pos+16,pos+20].every(p => u32(p) === 0), 'bulk wrong returned attrs');
    let cur = pos + 24;
    if (mask & 0x20000000) {
      need(u32(cur) === 0, 'bulk entry error');
      cur += 4;
    }
    need(pos + size - cur >= 12, 'bulk incomplete fixed fields');
    const off = u32(cur) | 0;
    const n = u32(cur+4);
    const type = u32(cur+8);
    const start = cur + off;
    need(start >= cur + 12 && n >= 2 && n <= 256 && start <= pos + size - n &&
      data[start+n-1] === 0, 'bulk invalid name span');
    const ascii = data.slice(start, start+n-1);
    need(ascii.every(x => x >= 32 && x < 127 && x !== 47 && x !== 92), 'bulk invalid name bytes');
    const name = String.fromCharCode.apply(null, ascii);
    need(name !== '.' && name !== '..' && Object.prototype.hasOwnProperty.call(wanted,name) &&
      !Object.prototype.hasOwnProperty.call(seen,name), 'bulk unknown/repeated member');
    const kind = wanted[name][0];
    need((kind === 'file' && type === 1) || (kind === 'directory' && type === 2) ||
      (kind === 'link' && type === 5), 'bulk dirent type mismatch');
    seen[name] = true;
    pos += size;
  }
  return pos;
}

ObjC.bindFunction('getattrlistbulk', ['int',['int','void *','void *','unsigned long','unsigned long long']]);

function enumeration(fd, wanted) {
  const names = Object.create(null);
  const n = Object.keys(wanted).length;
  const own = $.openat(fd, '.', directoryOpen);
  need(Number.isSafeInteger(own) && own >= 7, 'bulk scan open refused');
  let input = null, buffer = null;
  try {
    need(same(inspect(fd, 0x41c0), inspect(own,0x41c0)), 'bulk scan identity changed');
    const request = 'BQAAAAkAAKAAAAAAAAAAAAAAAAAAAAAA';
    const seed = $.NSData.alloc.initWithBase64EncodedStringOptions($(request),0);
    input = $.calloc(1,24);
    const cap = 8192;
    buffer = $.calloc(1,cap);
    need(seed && input && buffer && Number(seed.length) === 24, 'bulk allocate refused');
    seed.getBytesLength(input,24);
    // Both buffers passed to the kernel are caller-owned.
    need(encoded(input,24) === request, 'bulk request ABI mismatch');
    let total = 0;
    for (let batch=0; batch<=n; batch++) {
      $.memset(buffer,255,cap);
      trace('bulk');
      const count = $.getattrlistbulk(own,input,buffer,cap,0);
      need(Number.isSafeInteger(count) && count >= 0 && count <= n - total, 'bulk syscall or cardinality refused');
      if (count === 0) {
        need(total === n && Object.keys(names).length === n &&
          same(inspect(fd,0x41c0),inspect(own,0x41c0)), 'bulk incomplete or moved');
        return;
      }
      trace('bulk-parse');
      bulkNames(bytes(buffer,cap),count,wanted,names);
      total += count;
    }
    throw Error('bulk finite scan exhausted');
  } finally {
    if (buffer) $.free(buffer);
    if (input) $.free(input);
    need($.close(own) === 0, 'bulk scan close refused');
  }
}

function digestMember(fd, size, hash) {
  trace('digest');
  const ctx = $.calloc(1, 104), buf = $.calloc(1, 65536), digest = $.calloc(1, 32);
  try {
    need(ctx && buf && digest && $.CC_SHA256_Init(ctx) === 1, 'digest initialization refused');
    const handle = $.NSFileHandle.alloc.initWithFileDescriptorCloseOnDealloc(fd, false);
    need(handle, 'read outside pin');
    function chunk(want, exact) {
      let data;
      try {
        data = handle.readDataOfLength(want);
      } catch {
        throw Error('read outside pin');
      }
      need(data, 'read outside pin');
      const reported = data.length;
      need(reported != null && Number.isSafeInteger(Number(reported)) &&
           Number(reported) === exact, 'read outside pin');
      return data;
    }
    let total = 0;
    while (total < size) {
      const want = Math.min(65536, size - total);
      const data = chunk(want, want);
      data.getBytesLength(buf, want);
      need($.CC_SHA256_Update(ctx, buf, want) === 1, 'digest update refused');
      total += want;
    }
    chunk(1, 0); // Only a successful, empty NSData establishes EOF at the pinned size.
    need(total === size && $.CC_SHA256_Final(digest, ctx) === 1 &&
         bytes(digest, 32).map(n => n.toString(16).padStart(2, '0')).join('') === hash, 'member digest refused');
  } finally {
    if (digest) $.free(digest);
    if (buf) $.free(buf);
    if (ctx) $.free(ctx);
  }
}

function linkTarget(parent, name, text) {
  trace('link');
  const b = $.calloc(1, 129);
  try {
    need(b && text.length > 0 && text.length <= 128, 'link target pin refused');
    const n = $.readlinkat(parent, name, b, 129);
    need(n === text.length && bytes(b, n).every((x, i) => x === text.charCodeAt(i)), 'link target refused');
  } finally { if (b) $.free(b); }
}

function verifyTree(root, device) {
  const snapshot = [];
  function walk(fd, prefix) {
    const want = expected[prefix] || Object.create(null);
    enumeration(fd, want, device);
    for (const name of Object.keys(want).sort()) {
      const row = want[name], rel = prefix ? prefix + '/' + name : name;
      const before = atstat(fd, name, null, row, device);
      member(fd, name, row[0] === 'directory' ? directoryOpen : row[0] === 'file' ? fileOpen : 0x01200104, function(child) {
        need(atstat(fd, name, child, row, device) === before, 'held member differs');
        if (row[0] === 'directory') walk(child, rel);
        else if (row[0] === 'file') digestMember(child, row[2], row[3]);
        else if (row[0] === 'link') linkTarget(fd, name, row[3]);
        else throw Error('wrong compiled member type');
        need(atstat(fd, name, child, row, device) === before &&
             atstat(fd, name, null, row, device) === before, 'member changed');
      });
      snapshot.push(rel + ':' + before);
    }
    enumeration(fd, want, device);
  }
  walk(root, '');
  need(snapshot.length === 296, 'incomplete descriptor walk');
  return snapshot.join('\n');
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
  const observed = verifyTree(stageFd, stage.device);
  // A one-shot name re-open detects observable substitution before the only write.
  const recheck = inside(previewFd, stageName, directoryOpen);
  need(same(stage, inspect(recheck, 0x41c0)), 'staged entry changed');
  trace('rename');
  need($.renameatx_np(previewFd, stageName, previewFd, finalName, 4) === 0,
       'atomic no-replace commit refused');
  const committed = inside(previewFd, finalName, directoryOpen);
  need(same(stage, inspect(committed, 0x41c0)) &&
       verifyTree(committed, stage.device) === observed,
       'postcommit state uncertain; do not retry');
  return 'inert M70 full tree committed';
}
try { commit(); } finally {
  for (let i = held.length - 1; i >= 0; i--) $.close(held[i]);
}
