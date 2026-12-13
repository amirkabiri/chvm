// This script deliberately never runs as part of the production build or pack.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.GITHUB_REPOSITORY, 'amirkabiri/chvm');
assert.equal(process.env.GITHUB_EVENT_NAME, 'pull_request');
assert.equal(process.env.GITHUB_BASE_REF, 'feat/windows-m70-managed-opt-in');
assert.equal(process.platform, 'win32');
const source = 'src/commands/open.ts';
let bytes = await readFile(source);
const blob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
// Verify exact reviewed input. Git on Windows may have checked it out in CRLF.
if (blob !== '51c13a81e979dfc21f446e3b150aa606cb70bbaa') {
  bytes = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));
  assert.equal(createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex'),
    '51c13a81e979dfc21f446e3b150aa606cb70bbaa');
}
let text = bytes.toString('utf8');
const changes = [
  [
    "import { join, relative } from 'node:path';",
    "import { basename, dirname, join, relative } from 'node:path';"
  ],
  [
    "import { refuseWindowsHistoricalLaunch, windowsHistoricalPreviewEnabled, withWindowsHistoricalPreview }",
    "import { assertWindowsHistoricalReceipt, refuseWindowsHistoricalLaunch, reservedWindowsHistoricalRevision, verifyWindowsHistoricalExecutable, windowsHistoricalPreviewEnabled, windowsHistoricalRevision, withWindowsHistoricalPreview }"
  ],
  [
    "export async function openCommand(",
    "// CI qualification candidate only. Never installed by the ordinary build.\nasync function candidateScope(home: string): Promise<boolean> {\n  if (!isWindows() || process.env.CHVM_WINDOWS_M70_CI_QUALIFICATION !== '1' ||\n      process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== 'amirkabiri/chvm' ||\n      process.env.RUNNER_OS !== 'Windows' || process.env.RUNNER_ARCH !== 'X64' ||\n      !process.env.RUNNER_TEMP || !(await windowsHistoricalPreviewEnabled())) return false;\n  try {\n    const realHome = await fs.realpath(home);\n    const parent = dirname(realHome);\n    return basename(realHome) === 'browser home' &&\n      /^chvm-win-legacy-[a-f0-9]{32}$/.test(basename(parent)) &&\n      relative(await fs.realpath(process.env.RUNNER_TEMP), dirname(parent)) === '';\n  } catch { return false; }\n}\n\nexport async function openCommand("
  ],
  [
    "    refuseWindowsHistoricalLaunch(version);",
    "    const testScope = await candidateScope(chvmHome);\n    if (version !== windowsHistoricalRevision || !testScope || options.disableCors) {\n      refuseWindowsHistoricalLaunch(version);\n    }"
  ],
  [
    "    refuseWindowsHistoricalLaunch(versionToOpen.revision, (installed as Record<string, unknown>)[versionToOpen.version]);",
    "    const windowsCandidate = testScope && !options.disableCors &&\n      reservedWindowsHistoricalRevision(versionToOpen.revision);\n    if (windowsCandidate) {\n      assertWindowsHistoricalReceipt(versionToOpen.version, installed as Record<string, unknown>);\n    } else {\n      refuseWindowsHistoricalLaunch(versionToOpen.revision, (installed as Record<string, unknown>)[versionToOpen.version]);\n    }"
  ],
  [
    "    refuseWindowsHistoricalLaunch(versionToOpen.revision, latestInstalled?.[versionToOpen.version]);",
    "    if (windowsCandidate) assertWindowsHistoricalReceipt(versionToOpen.version, latestInstalled);\n    else refuseWindowsHistoricalLaunch(versionToOpen.revision, latestInstalled?.[versionToOpen.version]);"
  ],
  [
    "    if (isMacOSArm()) await verifyMacBundleEntry(directory);",
    "    if (windowsCandidate) {\n      if (relative(join(directory, 'chrome.exe'), executablePath) !== '') {\n        throw new Error('The Windows Chromium 70 preview executable directory is invalid.');\n      }\n      await verifyWindowsHistoricalExecutable(executablePath);\n    }\n    if (isMacOSArm()) await verifyMacBundleEntry(directory);"
  ],
  [
    "    const profileDir = preview ? await fs.mkdtemp(join(profiles, 'preview-')) : join(profiles, versionToOpen.version);\n    if (!preview) await ensureDirectProfileDirectory(profileDir);",
    "    const isolated = preview || windowsCandidate;\n    const profileDir = isolated ? await fs.mkdtemp(join(profiles, 'preview-')) : join(profiles, versionToOpen.version);\n    if (!isolated) await ensureDirectProfileDirectory(profileDir);"
  ],
  [
    "    if (preview) {\n      console.warn('Historical Chromium preview:",
    "    if (isolated) {\n      console.warn('Historical Chromium preview:"
  ]
];
for (const [before, after] of changes) {
  assert.equal(text.split(before).length, 2, 'Expected one exact candidate edit');
  text = text.replace(before, () => after);
}
await writeFile(source, text);
console.log('Applied a temporary, exact-input Windows M70 launch candidate for this disposable CI pack.');
