"""Test-only evidence: exact M70 archive versus independently opened staged tree."""
from __future__ import annotations

from collections import Counter
from contextlib import contextmanager, nullcontext
import ctypes as C
from dataclasses import asdict, dataclass
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import stat
import subprocess
import sys
import zipfile

REVISION = "587811"
SHA256 = "2878816a49e2eeaac4f9e689d05668eb51d0e5e0d1c071756d3a4dfcf35cfcd0"
ZIP_SIZE = 86_617_705
APP = "chrome-mac/Chromium.app"
D = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
F = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC


PHASE = "bootstrap"
BRIDGE_CODES = frozenset(["postcommit-uncertain","member-acl","root-acl","member-owner","member-mode","member-device","member-inode","member-fstatx","member-fstatat","member-open","member-digest","member-read","digest-init","digest-update","link-target","member-identity","member-changed","fdopendir","errno-pointer","readdir","dirent-record","dirent-name","dirent-extra","dirent-missing","abi-bytes","abi-length","exclusive-rename","bridge-input","interpreter-path","interpreter-signature","script-digest","interpreter-spawn","timeout","spawn-error","interpreter-signal","bulk-call","bulk-record","bulk-protocol","interpreter-sigsegv-bulk","interpreter-sigsegv-bulk-parse","interpreter-sigbus-bulk","interpreter-sigbus-bulk-parse","interpreter-sigabrt-bulk","interpreter-sigabrt-bulk-parse","interpreter-sigkill-bulk","interpreter-sigkill-bulk-parse","interpreter-other-bulk","interpreter-other-bulk-parse","interpreter-sigsegv-loaded","interpreter-sigbus-loaded","interpreter-sigabrt-loaded","interpreter-sigkill-loaded","interpreter-other-loaded","interpreter-sigsegv-fdopendir","interpreter-sigbus-fdopendir","interpreter-sigabrt-fdopendir","interpreter-sigkill-fdopendir","interpreter-other-fdopendir","interpreter-sigsegv-errno","interpreter-sigbus-errno","interpreter-sigabrt-errno","interpreter-sigkill-errno","interpreter-other-errno","interpreter-sigsegv-readdir","interpreter-sigbus-readdir","interpreter-sigabrt-readdir","interpreter-sigkill-readdir","interpreter-other-readdir","interpreter-sigsegv-dirent","interpreter-sigbus-dirent","interpreter-sigabrt-dirent","interpreter-sigkill-dirent","interpreter-other-dirent","interpreter-sigsegv-digest","interpreter-sigbus-digest","interpreter-sigabrt-digest","interpreter-sigkill-digest","interpreter-other-digest","interpreter-sigsegv-link","interpreter-sigbus-link","interpreter-sigabrt-link","interpreter-sigkill-link","interpreter-other-link","interpreter-sigsegv-rename","interpreter-sigbus-rename","interpreter-sigabrt-rename","interpreter-sigkill-rename","interpreter-other-rename","interpreter-sigsegv-no-phase","interpreter-sigbus-no-phase","interpreter-sigabrt-no-phase","interpreter-sigkill-no-phase","interpreter-other-no-phase","interpreter-result","bridge-symbol"])


class Refused(Exception):
    pass


def check(ok, reason):
    if not ok:
        raise Refused(reason)


@dataclass(frozen=True)
class Entry:
    kind: str
    mode: int = 0
    size: int = 0
    value: str = ""


def hash_stream(stream):
    return hashlib.file_digest(stream, "sha256").hexdigest()


@contextmanager
def opened(name, flags, parent=None):
    fd = os.open(name, flags, 0o600, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


def nofollow_stat(parent, name):
    return os.stat(name, dir_fd=parent, follow_symlinks=False)


def identity(st):
    return st.st_dev, st.st_ino, stat.S_IFMT(st.st_mode)


def same(parent, name, st):
    check(identity(nofollow_stat(parent, name)) == identity(st), "visible name identity changed")


class DarwinACL:
    # Apple Libc include/sys/acl.h: EXTENDED=0x100; ALLOW=1; LIST_DIRECTORY=1<<1.
    EXTENDED = 0x100

    def __init__(self):
        self.lib = C.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
        self.read_acl = C.CDLL(str(Path.cwd() / "acl-fixture.dylib")).chvm_fixture_no_acl
        self.read_acl.restype = C.c_int
        self.read_acl.argtypes = [C.c_int]
        ptr = C.c_void_p
        integer = C.c_int
        ref = C.POINTER(ptr)
        for name, result, args in (
            ("acl_free", integer, [ptr]),
            ("acl_init", ptr, [integer]),
            ("acl_create_entry", integer, [ref, ref]),
            ("acl_set_tag_type", integer, [ptr, integer]),
            ("acl_set_qualifier", integer, [ptr, ptr]),
            ("acl_get_permset", integer, [ptr, ref]),
            ("acl_add_perm", integer, [ptr, integer]),
            ("acl_set_permset", integer, [ptr, ptr]),
            ("acl_set_fd_np", integer, [integer, ptr, integer]),
            ("mbr_uid_to_uuid", integer, [C.c_uint32, ptr]),
        ):
            f = getattr(self.lib, name)
            f.restype = result
            f.argtypes = args

    def trivial(self, fd):
        return self.read_acl(fd) == 1

    def add_owner_only_test_acl(self, fd):
        acl = C.c_void_p(self.lib.acl_init(1))
        entry, perms = C.c_void_p(), C.c_void_p()
        uid = (C.c_ubyte * 16)()
        check(acl.value, "test ACL allocation")
        try:
            check(self.lib.mbr_uid_to_uuid(os.getuid(), C.byref(uid)) == 0 and
                  self.lib.acl_create_entry(C.byref(acl), C.byref(entry)) == 0 and
                  self.lib.acl_set_tag_type(entry, 1) == 0 and
                  self.lib.acl_set_qualifier(entry, C.byref(uid)) == 0 and
                  self.lib.acl_get_permset(entry, C.byref(perms)) == 0 and
                  self.lib.acl_add_perm(perms, 1 << 1) == 0 and
                  self.lib.acl_set_permset(entry, perms) == 0 and
                  self.lib.acl_set_fd_np(fd, acl, self.EXTENDED) == 0,
                  "test ACL setup")
        finally:
            self.lib.acl_free(acl)


def expected_zip(archive_fd, known_links):
    check(os.fstat(archive_fd).st_size == ZIP_SIZE, 'archive size does not match exact M70')
    with os.fdopen(os.dup(archive_fd), 'rb') as stream:
        return expected_stream(stream, known_links)


def expected_stream(stream, known_links):
    check(hash_stream(stream) == SHA256, 'archive bytes do not match exact M70')
    stream.seek(0)
    with zipfile.ZipFile(stream) as archive:
        members = archive.infolist()
        check(len(members) == 293 and sum(m.file_size for m in members) == 195_470_589
              and max(m.file_size for m in members) == 136_948_580, "archive limits")
        table, folded = {}, set()
        for m in members:
            n = m.filename.removesuffix("/")
            parts = n.split("/")
            check(m.orig_filename == m.filename and n and "\\" not in n and
                  all(p not in ("", ".", "..") for p in parts) and
                  (n in ("chrome-mac", APP) or n.startswith(APP + "/")) and
                  all(32 <= ord(ch) < 127 for ch in n) and n.casefold() not in folded,
                  "invalid archive member name")
            folded.add(n.casefold())
            raw = m.external_attr >> 16
            kind, mode = stat.S_IFMT(raw), stat.S_IMODE(raw)
            if kind == stat.S_IFDIR:
                check(m.is_dir() and m.file_size == 0, "invalid archived directory")
                # The unchanged stager explicitly gives every staged directory 0700.
                entry = Entry("directory", 0o700)
            elif kind == stat.S_IFREG:
                check(not m.is_dir() and mode in (0o644, 0o755), "invalid archived file mode")
                with archive.open(m) as inner:
                    entry = Entry("file", mode, m.file_size, hash_stream(inner))
            elif kind == stat.S_IFLNK:
                check(not m.is_dir() and m.file_size <= 128 and n in known_links,
                      "unexpected archive link")
                target = archive.read(m).decode("ascii")
                check(target == known_links[n], "unexpected archive link target")
                entry = Entry("link", value=target)
            else:
                raise Refused("unsupported archived member type")
            table[n] = entry
    check(Counter(e.kind for e in table.values()) ==
          {"file": 151, "link": 7, "directory": 135}, "exact inventory counts")
    check({n: e.value for n, e in table.items() if e.kind == "link"} == known_links,
          "exact link set")
    for n in table:
        parent = str(PurePosixPath(n).parent)
        check(parent == "." or parent in table and table[parent].kind == "directory",
              "archive missing explicit parent")
    return table


def staged_link_mode(mode):
    # The scratch stager inherits umask 077; local symlink mode must be exact.
    return mode == (stat.S_IFLNK | 0o700)


def verify(root, name, expected, acl, previsit=None, *, stage_fd=None):
    """Observer only: same-device identity and closed contents at observation points."""
    tree = {}
    for n in expected:
        key = PurePosixPath(n)
        tree.setdefault(str(key.parent), {})[key.name] = n
    dev = os.fstat(root).st_dev
    observations = {}

    def remember(rel, st):
        observations[rel] = (*identity(st), st.st_mode, st.st_uid, st.st_nlink)

    def safe(fd, kind, mode):
        st = os.fstat(fd)
        check(st.st_dev == dev and st.st_uid == os.getuid() and
              stat.S_IMODE(st.st_mode) == mode and
              (stat.S_ISDIR(st.st_mode) if kind == "directory" else
               stat.S_ISREG(st.st_mode) and st.st_nlink == 1), "unsafe descriptor metadata")
        check(acl.trivial(fd), "nontrivial descriptor ACL")
        return st

    def visit(directory, prefix):
        wanted = tree.get(prefix, {})
        check(set(os.listdir(directory)) == set(wanted), "missing or extra member")
        for child, rel in sorted(wanted.items()):
            row = expected[rel]
            seen = nofollow_stat(directory, child)
            check(seen.st_uid == os.getuid() and seen.st_dev == dev, "foreign member")
            if previsit is not None:
                previsit(directory, child, rel)
            same(directory, child, seen)
            if row.kind == "link":
                check(staged_link_mode(seen.st_mode), "unexpected staged link mode")
                check(stat.S_ISLNK(seen.st_mode) and seen.st_nlink == 1 and
                      os.readlink(child, dir_fd=directory) == row.value, "unexpected link")
            else:
                with opened(child, D if row.kind == "directory" else F, directory) as fd:
                    held = safe(fd, row.kind, row.mode)
                    check(identity(held) == identity(seen), "held member identity changed")
                    if row.kind == "directory":
                        visit(fd, rel)
                    else:
                        check(held.st_size == row.size, "file size differs")
                        with os.fdopen(os.dup(fd), "rb") as member:
                            check(hash_stream(member) == row.value, "file bytes differ")
                        after = os.fstat(fd)
                        check((held.st_size, held.st_mtime_ns, held.st_ctime_ns) ==
                              (after.st_size, after.st_mtime_ns, after.st_ctime_ns), "file changed while held")
                    check(identity(safe(fd, row.kind, row.mode)) == identity(held),
                          "checked descriptor identity changed")
            same(directory, child, seen)
            remember(rel, seen)
        check(set(os.listdir(directory)) == set(wanted), "tree changed during observation")

    seen = nofollow_stat(root, name)
    if previsit is not None:
        previsit(root, name, ".")
    manager = opened(name, D, root) if stage_fd is None else nullcontext(stage_fd)
    with manager as candidate:
        held = safe(candidate, "directory", 0o700)
        check(identity(held) == identity(seen), "held stage identity changed")
        remember(".", held)
        visit(candidate, ".")
        same(root, name, safe(candidate, "directory", 0o700))
    return observations


def observe_member_opens(expected, counts):
    # Independent openat probe: same SDK-asserted flags as the signed bridge.
    # Record only a fixed kind and status. This observation never admits a member.
    flags = {"directory": D, "file": F, "link": F | 0x00200000}  # Darwin O_SYMLINK

    def observe(parent, name, rel):
        if rel == ".":
            return
        kind = expected[rel].kind
        try:
            seen = nofollow_stat(parent, name)
            with opened(name, flags[kind], parent) as fd:
                result = "same-identity" if identity(os.fstat(fd)) == identity(seen) else "different-identity"
        except OSError as error:
            n = error.errno
            result = f"errno-{n}" if type(n) is int and 0 < n <= 255 else "errno-unavailable"
        counts[(kind, result)] += 1

    return observe


def report_link_modes(label, observations):
    # Independent descriptor-relative no-follow stat from verify(); expose no names.
    modes = Counter(row[3] for row in observations.values() if row[2] == stat.S_IFLNK)
    summary = ",".join(f"{mode:06o}x{count}" for mode, count in sorted(modes.items()))
    print(f"Independent symlink modes ({label}): {summary}", flush=True)


def inert_controls(root, acl):
    check(staged_link_mode(0o120700) and
          all(not staged_link_mode(mode) for mode in (0o120777, 0o120701, 0o120600, 0o100700, 0o040700)),
          "synthetic link mode controls")
    print("Independent link mode controls: exactly 120700 admitted; five wrong modes refused.", flush=True)
    fixture = {
        "data": Entry("directory", 0o700),
        "data/file": Entry("file", 0o600, 2, hashlib.sha256(b"ok").hexdigest()),
        "alias": Entry("link", value="data/file"),
    }

    def expect(name, reason, configure=None, previsit=None, success=False):
        os.mkdir(name, 0o700, dir_fd=root)
        with opened(name, D, root) as candidate:
            os.mkdir("data", 0o700, dir_fd=candidate)
            os.symlink("data/file", "alias", dir_fd=candidate)
            with opened("data", D, candidate) as data:
                with opened("file", os.O_WRONLY | os.O_EXCL | os.O_CREAT | os.O_NOFOLLOW, data) as fd:
                    check(os.write(fd, b"ok") == 2, "create synthetic file")
                if configure is not None:
                    configure(candidate, data)
        try:
            observations = verify(root, name, fixture, acl, previsit)
        except Refused as ex:
            check(not success and str(ex) == reason, "wrong synthetic refusal")
        else:
            check(success, "synthetic case unexpectedly accepted")
            report_link_modes("synthetic control", observations)

    def mode(_, data):
        os.fchmod(data, 0o750)

    def content(_, data):
        with opened("file", os.O_WRONLY | os.O_NOFOLLOW, data) as fd:
            check(os.write(fd, b"NO") == 2, "change synthetic contents")

    def substitute(parent, name, rel):
        if rel == "data":
            os.rename(name, "replaced-data", src_dir_fd=parent, dst_dir_fd=parent)
            os.mkdir(name, 0o700, dir_fd=parent)

    def extra(_, data):
        with opened("extra", os.O_WRONLY | os.O_EXCL | os.O_CREAT | os.O_NOFOLLOW, data):
            pass

    expect("control-good", None, success=True)
    expect("control-missing", "missing or extra member", lambda _, data: os.unlink("file", dir_fd=data))
    expect("control-extra", "missing or extra member", extra)
    expect("control-bytes", "file bytes differ", content)
    expect("control-mode", "unsafe descriptor metadata", mode)
    expect("control-acl", "nontrivial descriptor ACL", lambda _, data: acl.add_owner_only_test_acl(data))
    expect("control-swap", "visible name identity changed", previsit=substitute)



STAGE = "stage-m70"
DEST = "chromium-70.0.3538.0-r587811"
GENERATION = "1535675102590813"
FIXTURE = "scripts/research/preview-homes"


def write_fixed(parent, name, contents):
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
                 0o600, dir_fd=parent)
    with os.fdopen(fd, "wb") as target:
        check(target.write(contents) == len(contents), "fixture write incomplete")


def absent(parent, name):
    try:
        nofollow_stat(parent, name)
    except FileNotFoundError:
        return True
    return False


def exercise_transaction(anchor, generated, expected, acl, repo, node, scratch):
    global PHASE
    PHASE = "transaction-prepare"
    bridge = repo / FIXTURE / "m70-atomic-bridge.mjs"
    os.mkdir("ordinary", 0o700, dir_fd=anchor)
    os.mkdir("preview", 0o700, dir_fd=anchor)
    with opened("ordinary", D, anchor) as ordinary, opened("preview", D, anchor) as preview:
        ord_stat = os.fstat(ordinary)
        preview_stat = os.fstat(preview)
        write_fixed(ordinary, "sentinel", b"ordinary untouched\n")
        check(absent(preview, STAGE) and absent(preview, DEST) and acl.trivial(preview), "new preview not empty")
        with opened(generated, D, anchor) as staged:
            same(anchor, generated, os.fstat(staged))
            # Scratch setup only. The final name is touched only by the JXA fixture.
            os.rename(generated, STAGE, src_dir_fd=anchor, dst_dir_fd=preview)
            same(preview, STAGE, os.fstat(staged))
            manifest = json.dumps({n: asdict(e) for n, e in expected.items()},
                                  sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")
            receipt = (json.dumps({"version": "70.0.3538.0", "revision": REVISION,
                                  "generation": GENERATION, "archive_sha256": SHA256,
                                  "manifest_sha256": hashlib.sha256(manifest).hexdigest()},
                                 sort_keys=True, separators=(",", ":")) + "\n").encode("ascii")
            markers = {"payload": b"inert-m70\n", "receipt": b"r587811\n", "manifest-receipt.json": receipt}
            check(not (expected.keys() & markers.keys()), "metadata shadows official archive")
            full = dict(expected)
            for name, content in markers.items():
                write_fixed(staged, name, content)
                full[name] = Entry("file", 0o600, len(content), hashlib.sha256(content).hexdigest())

            def call(operation):
                global PHASE
                PHASE = "bridge-" + operation
                fds = (anchor, preview, staged)
                run = subprocess.run([str(node), str(bridge), operation, *(str(fd) for fd in fds)],
                                     pass_fds=fds, cwd=scratch, timeout=120, text=True, capture_output=True,
                                     check=False, env={"HOME": str(scratch), "PATH": "/usr/bin:/bin", "LC_ALL": "C"})
                if run.returncode != 0:
                    code = run.stderr.removeprefix("bridge:").removesuffix("\n")
                    mode = re.fullmatch(r"member-mode:(file|directory|link):[01][0-7]{5}:[01][0-7]{5}", code)
                    if (code not in BRIDGE_CODES and not mode) or run.stderr != "bridge:" + code + "\n":
                        code = "unclassified-child"
                    raise Refused(PHASE + ":" + code)
                check(run.stderr == "" and run.stdout == operation + "\n", "unexpected bridge response")

            os.mkdir(DEST, 0o700, dir_fd=preview)
            with opened(DEST, D, preview) as occupied:
                occ = os.fstat(occupied)
                PHASE = "occupied-before"
                open_counts = Counter()
                pre = verify(preview, STAGE, full, acl, observe_member_opens(full, open_counts), stage_fd=staged)
                print("Independent M70 member openat: " + ",".join(
                    f"{kind}:{result}x{count}" for (kind, result), count in sorted(open_counts.items())), flush=True)
                report_link_modes("M70 staged", pre)
                call("occupied")
                PHASE = "occupied-after"
                same(preview, DEST, occ)
                check(not os.listdir(occupied), "occupied target changed")
                check(verify(preview, STAGE, full, acl, stage_fd=staged) == pre, "refusal changed stage")
            same(preview, DEST, occ)
            os.rmdir(DEST, dir_fd=preview)  # only the synthetic control the fixture created
            check(absent(preview, DEST), "fixed destination preflight differed")
            PHASE = "commit-before"
            before = verify(preview, STAGE, full, acl, stage_fd=staged)
            call("commit")
            PHASE = "commit-after"
            # Unknown completion is fatal, never retried or rolled forward.
            check(absent(preview, STAGE), "old staging entry remains")
            after = verify(preview, DEST, full, acl, stage_fd=staged)
            check(after == before and len(after) == 297, "committed tree identities changed")
            same(anchor, "ordinary", ord_stat)
            same(anchor, "preview", preview_stat)
            check(os.listdir(ordinary) == ["sentinel"] and set(os.listdir(preview)) == {DEST},
                  "scratch sibling namespace changed")
            with opened("sentinel", F, ordinary) as sentinel:
                check(os.read(sentinel, 64) == b"ordinary untouched\n", "ordinary sentinel changed")


def main():
    global PHASE
    check(sys.platform == "darwin" and platform.machine() == "arm64" and
          sys.version_info >= (3, 11) and 0 < os.getuid() == os.geteuid(), "native non-root fixture")
    check(len(sys.argv) == 3, "expected checkout and Node paths only")
    node = Path(sys.argv[2]).resolve(strict=True)
    check(node.is_file() and os.access(node, os.X_OK), "Node entry unavailable")
    repo = Path(sys.argv[1]).resolve(strict=True)
    scratch = Path.cwd()
    check(re.fullmatch(r"chvm-m70-held\.[A-Za-z0-9]{8}", scratch.name), "fixed scratch only")
    os.umask(0o077)
    acl = DarwinACL()
    rows = json.loads((repo / "src/lib/apple-silicon-trial-pins.json").read_text())
    (pin,) = [r for r in rows if r["milestone"] == 70]
    check(pin["pin"]["name"] == f"Mac/{REVISION}/chrome-mac.zip" and
          pin["inventory"]["sha256"] == SHA256 and not pin["inventory"]["writableFiles"] and
          not pin["inventory"]["implicitDirectories"], "M70 pin identity")
    with opened(".", D) as root:
        top = os.fstat(root)
        check(stat.S_IMODE(top.st_mode) == 0o700 and top.st_uid == os.getuid() and
              acl.trivial(root), "scratch mode/owner/ACL")
        PHASE = "inert-controls"
        inert_controls(root, acl)
        PHASE = "archive-observer"
        with opened("browser.zip", F, root) as source:
            src = os.fstat(source)
            check(stat.S_ISREG(src.st_mode) and src.st_uid == os.getuid() and src.st_nlink == 1 and
                  src.st_dev == top.st_dev and acl.trivial(source), "source descriptor metadata")
            expected = expected_zip(source, pin["inventory"]["links"])
            same(root, "browser.zip", src)
        PHASE = "archive-stager"
        # Use the unchanged source injected by the existing bundler and the same fixed argv.
        script = (repo / "scripts/stage-mac-arm-historical-archive.py").read_text()
        run = subprocess.run([sys.executable, "-I", "-B", "-c", script,
                              "--reviewed-pin-from-stdin", "--keep-staged", str(scratch / "browser.zip")],
                             input=json.dumps(pin), text=True, capture_output=True, check=True,
                             timeout=160, cwd="/",
                             env={"TMPDIR": str(scratch), "PATH": "/usr/bin:/bin", "LC_ALL": "C"})
        check(len(run.stdout) <= 8192, "unexpected stage report length")
        report = json.loads(run.stdout)
        check(report["archive"] == f"Mac/{REVISION}" and report["browserExecuted"] is False and
              report["files"] == 151 and report["links"] == 7 and
              report["mainAndFrameworkArchitectures"] == [["x86_64"], ["x86_64"]], "unexpected stage report")
        seen = [n for n in os.listdir(root) if re.fullmatch(r"chvm-mac-historical-owned-[A-Za-z0-9_-]{6,32}", n)]
        check(len(seen) == 1 and report["stagedBundle"] == str(scratch / seen[0] / APP),
              "stage report escaped fixed scratch or ambiguous output")
        same(root, "browser.zip", src)
        exercise_transaction(root, seen[0], expected, acl, repo, node, scratch)
    print("Complete M70 scratch tree and every member identity matched before and after exclusive commit. No browser or publication.")


if __name__ == "__main__":
    try:
        main()
    except Refused as refusal:
        raise SystemExit("M70 fixture refused: " + str(refusal)) from None
    except (OSError, subprocess.SubprocessError, ValueError, KeyError):
        raise SystemExit("M70 fixture refused at " + PHASE + ": archive, staging, or descriptor failure") from None
