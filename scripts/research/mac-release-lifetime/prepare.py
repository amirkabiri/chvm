"""Prepare only a disposable, nonpublishable native/CLI source copy."""
import json
from pathlib import Path
import shutil
import sys

repo = Path(__file__).resolve().parents[3]
mode, target, source = sys.argv[1:]
target = Path(target)

def exact_replace(text, old, new):
    assert text.count(old) == 1, "fixture source boundary changed"
    return text.replace(old, new, 1)

if mode == "native":
    text = Path(source).read_text()
    text = exact_replace(text, "#include <unistd.h>\n", """#include <unistd.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/un.h>

/* Requests still end at stdin EOF. fd 3 independently signals whether the
 * installed parent's lifetime socket is open; no bytes are sent on fd 3. */
static int lifetime_mode;
static int lifetime_open(void) {
  struct pollfd life = { .fd = 3, .events = POLLIN };
  return !lifetime_mode || poll(&life, 1, 0) == 0;
}
static int admit_lifetime_fd(void) {
  struct sockaddr_un address;
  socklen_t size = sizeof(address);
  int type;
  socklen_t type_size = sizeof(type);
  return getsockname(3, (struct sockaddr *)&address, &size) == 0 &&
    size >= offsetof(struct sockaddr_un, sun_path) && address.sun_family == AF_UNIX &&
    getsockopt(3, SOL_SOCKET, SO_TYPE, &type, &type_size) == 0 &&
    type_size == sizeof(type) && type == SOCK_STREAM && lifetime_open();
}
""")
    text = exact_replace(text, '  const int write_mode = strcmp(argv[1], "write-v1") == 0;',
        """  lifetime_mode = strcmp(argv[1], "write-lifetime-v2") == 0;
  if (lifetime_mode && !admit_lifetime_fd()) return 2;
  const int write_mode = lifetime_mode || strcmp(argv[1], "write-v1") == 0;""")
    text = exact_replace(text, "    if (!chvm_valid_wire_record(input, bytes)) return 2;",
        "    if (!chvm_valid_wire_record(input, bytes) || !lifetime_open()) return 2;")
    text = exact_replace(text, "  if (!clear_stage(root, device)) return 0;",
        "  if (!lifetime_open() || !clear_stage(root, device)) return 0;")
    text = exact_replace(text, "      renameat(root, STAGE, root, name) == 0;",
        "      lifetime_open() && renameat(root, STAGE, root, name) == 0;")
    (target / "candidate.c").write_text(text)
elif mode == "cli":
    target.mkdir()
    for part in ("src", "README.md", "CHANGELOG.md", "tsconfig.json", "tsup.config.ts"):
        original = repo / part
        if original.is_dir():
            shutil.copytree(original, target / part)
        else:
            shutil.copy2(original, target / part)
    stage = target / "scripts"
    stage.mkdir()
    shutil.copy2(repo / "scripts/stage-mac-arm-historical-archive.py", stage)
    (target / "node_modules").symlink_to(repo / "node_modules", target_is_directory=True)
    manifest = json.loads((repo / "package.json").read_text())
    assert manifest.get("private") is None
    manifest.update(name="chvm-private-mac-lifetime-fixture", private=True)
    manifest["files"].append("dist/chvm-diagnostics-macos-arm64")
    (target / "package.json").write_text(json.dumps(manifest, indent=2) + "\n")
    assert len(source) == 64 and all(c in "0123456789abcdef" for c in source)
    bridge = (Path(__file__).with_name("driver.cjs").read_text()
              .replace("__EXPECTED_FIXTURE_HELPER_SHA256__", source))
    (target / "src/lifetime-fixture.cjs").write_text(bridge)
    cli = target / "src/cli.ts"
    text = cli.read_text()
    text = exact_replace(text, "import { getChvmHome } from './lib/storage.js';",
        """import { getChvmHome } from './lib/storage.js';
import fixture from './lifetime-fixture.cjs';""")
    text = exact_replace(text, "registerUpdateCommand(program, async result => {\n  if (result.ok) return;",
        """registerUpdateCommand(program, async result => {
  if (result.ok) { await fixture.complete(packageJson.private, getChvmHome(), 0); return; }""")
    text = exact_replace(text, "  if (report) await report;\n  // Preserve update",
        "  if (report) await report;\n  await fixture.complete(packageJson.private, getChvmHome(), 1);\n  // Preserve update")
    cli.write_text(text)
else:
    raise AssertionError("Source continuation not allowed")
