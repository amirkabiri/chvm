import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [work, reviewed, nativeReview, slot] = process.argv.slice(2);
assert.ok(work && reviewed && nativeReview && slot && process.argv.length === 6);
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.GITHUB_REPOSITORY, 'amirkabiri/chvm');
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const sha = (cwd, revision) => execFileSync('git.exe',['rev-parse',revision],{cwd,encoding:'utf8'}).trim();
const approved = '5e829371a43e3c908bdaa340c377444542d6a529';
const native = '7c67babf7c484bbb996682757a8bb9b6c3951b20';
assert.equal(sha(reviewed,'HEAD'), approved);
assert.equal(sha(nativeReview,'HEAD'), native);
const stock = '17279654845d5074ad33d7c293cdc6bc9d1ba33e';
assert.equal(sha(process.cwd(),stock), stock);
const gitFile = (cwd, ref, name) => execFileSync('git.exe',['show',ref + ':' + name],{cwd,encoding:'utf8'});
const overlay = [
  'src/commands/install.ts','src/commands/ls.ts','src/commands/open.ts',
  'src/lib/chromium-locator-registry.ts','src/lib/downloader.ts','src/lib/installed-executable.ts',
  'src/lib/snapshot-archive-metadata.ts','src/lib/storage.ts','src/lib/windows-historical-preview.ts',
];
for (const name of overlay) {
  const content = gitFile(reviewed, approved, name);
  assert.equal(readFileSync(join(reviewed,name),'utf8').replace(/\r\n/g,'\n'),content);
  writeFileSync(join(work,name), content);
}
const bridge = fileURLToPath(new URL('./bridge.ts', import.meta.url));
copyFileSync(bridge,join(work,'src/lib/windows-private-validation.ts'));
const opener = join(work,'src/commands/open.ts');
let open = readFileSync(opener,'utf8');
function substitute(text, literal, replacement) {
  assert.equal(text.split(literal).length,2,'Exact reviewed insertion context changed');
  return text.replace(literal,()=>replacement);
}
open = substitute(open, "import { assertWindowsPreviewPrivatePaths } from '../lib/windows-preview-private-paths.js';\nimport { verifyWindowsM70RuntimeTree } from '../lib/windows-m70-runtime-tree.js';",
  "import { validatePrivateWindowsM70 } from '../lib/windows-private-validation.js';");
open = substitute(open, "import { dirname, join, relative, resolve } from 'node:path';", "import { join, relative } from 'node:path';");
open = substitute(open, "  verifyWindowsHistoricalExecutable, windowsHistoricalPreviewEnabled, windowsHistoricalRevision,", "  windowsHistoricalPreviewEnabled, windowsHistoricalRevision,");
const start = open.indexOf("    if (windowsPreview) {\n      const installs = join(canonicalHome, 'installs');");
const stop = open.indexOf("    const args: string[]", start);
assert.ok(start >= 0 && stop > start);
open = open.slice(0,start) + [
  "    if (windowsPreview) {",
  "      await validatePrivateWindowsM70(canonicalHome, directory, executablePath);",
  "      throw new Error('Private Windows M70 validation completed. Browser launch is intentionally withheld.');",
  "    }",
  "    await ensureDirectProfileDirectory(profiles);",
  "    const profileDir = preview ? await fs.mkdtemp(join(profiles, 'preview-')) : join(profiles, versionToOpen.version);",
  "    if (!preview) await ensureDirectProfileDirectory(profileDir);",
  "",
  "",
].join('\n') + open.slice(stop);
open = substitute(open, "    if (isolated) {","    if (preview) {");
const childStart = open.indexOf("        const child = spawn(executablePath, args, {");
const childStop = open.indexOf("        let launchError",childStart);
assert.ok(childStart >= 0 && childStop > childStart);
open = open.slice(0,childStart) +
  "        const child = spawn(executablePath, args, { detached: true, stdio: 'ignore', shell: false });\n" +
  open.slice(childStop);
for (const remaining of ['assertWindowsPreviewPrivatePaths','verifyWindowsM70RuntimeTree','if (isolated)']) assert.ok(!open.includes(remaining));
writeFileSync(opener,open);

const directory = 'scripts/research/windows-m70-native-admission';
const reviewedInventory = join(nativeReview,directory,'prepare.mjs');
assert.equal(readFileSync(reviewedInventory,'utf8').replace(/\r\n/g,'\n'),gitFile(nativeReview,native,directory+'/prepare.mjs'));
execFileSync(process.execPath,[reviewedInventory,reviewed,join(slot,'inventory.generated.h')],{stdio:'inherit'});
const exactHelper = gitFile(nativeReview,native,directory+'/probe.cpp');
const cut = exactHelper.indexOf('static OwnedLocal* descriptor_output');
assert.ok(cut > 0);
const heldCore = exactHelper.slice(0,cut);
for (const bad of ['--hold','--guest','--seed-foreign','LogonUserW','CreateProcessW','int wmain(']) assert.ok(!heldCore.includes(bad));
const protocol = readFileSync(fileURLToPath(new URL('./protocol.cpp',import.meta.url)),'utf8');
const candidate = heldCore + '\n' + protocol;
for (const disallowed of ['--hold','--guest','--seed-foreign','LogonUserW','CreateProcessW','ShellExecute']) assert.ok(!candidate.includes(disallowed));
writeFileSync(join(slot,'helper.cpp'),candidate,{flag:'wx'});
console.log('Prepared private CLI against exact main and both immutable reviews. No browser launch path was included for historical M70.');
