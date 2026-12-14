"""One-shot real LaunchServices check using only a locally built AppKit fixture."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import time

VERSION = '92.0.4506.0'
REVISION = '882387'
MARKER = 'owned-window-count'
NATIVE_SOURCE = r'''
#import <AppKit/AppKit.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static NSString *profile;
static void expired(int signalNumber) { (void)signalNumber; _exit(124); }

@interface ChvmInertFixture : NSObject <NSApplicationDelegate>
@end
@implementation ChvmInertFixture
- (void)applicationDidFinishLaunching:(NSNotification *)event {
    (void)event;
    NSUInteger count = [NSApp.windows count]; // Only this fixture's own windows.
    if (count != 0) _exit(8);
    int root = open(profile.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    struct stat meta;
    if (root < 0 || fstat(root, &meta) != 0 || meta.st_uid != geteuid() ||
        (meta.st_mode & 0777) != 0700) _exit(9);
    int marker = openat(root, "owned-window-count", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    char line[96];
    int length = snprintf(line, sizeof line, "@NONCE@ %d %lu\n", getpid(), (unsigned long)count);
    if (marker < 0 || length < 1 || (size_t)length >= sizeof line ||
        write(marker, line, (size_t)length) != length || close(marker) != 0) _exit(10);
    close(root);
    _exit(0);
}
@end

static ChvmInertFixture *fixtureDelegate;
int main(int argc, const char *argv[]) {
    if (signal(SIGALRM, expired) == SIG_ERR) return 11;
    alarm(5);
    @autoreleasepool {
        if (argc != 3 || strcmp(argv[2], "about:blank") != 0) return 1;
        NSString *argument = [NSString stringWithUTF8String:argv[1]];
        NSString *prefix = @"--user-data-dir=";
        if (![argument hasPrefix:prefix]) return 2;
        profile = [argument substringFromIndex:prefix.length];
        NSString *bundle = NSBundle.mainBundle.bundlePath.stringByResolvingSymlinksInPath;
        NSString *home = bundle.stringByDeletingLastPathComponent.stringByDeletingLastPathComponent;
        NSString *expectedParent = [home stringByAppendingPathComponent:@"profiles"];
        if (![profile isEqualToString:profile.stringByResolvingSymlinksInPath] ||
            ![profile.stringByDeletingLastPathComponent isEqualToString:expectedParent] ||
            ![profile.lastPathComponent hasPrefix:@"preview-"]) return 3;
        NSApplication *app = NSApplication.sharedApplication;
        fixtureDelegate = [ChvmInertFixture new];
        app.delegate = fixtureDelegate;
        [app run];
    }
    return 4;
}
'''


def need(condition, message):
    if not condition:
        raise SystemExit(message)


def call(args, env, seconds, phase):
    try:
        result = subprocess.run(args, env=env, capture_output=True, timeout=seconds)
    except subprocess.TimeoutExpired:
        raise SystemExit(f'{phase} exceeded its deadline; not retried.') from None
    need(result.returncode == 0, f'{phase} did not succeed under stock runner policy.')
    return result


def marker_bytes(path):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        info = os.fstat(fd)
        need(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
             and info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == 0o600,
             'Fixture marker was not an owned private regular file.')
        return os.read(fd, 97)
    finally:
        os.close(fd)


def main():
    need(os.environ.get('GITHUB_ACTIONS') == 'true' and sys.platform == 'darwin'
         and os.uname().machine == 'arm64' and os.getuid() == os.geteuid() != 0,
         'Requires an unprivileged stock Apple Silicon CI runner.')
    os.umask(0o077)
    runner = Path(os.environ['RUNNER_TEMP']).resolve(strict=True)
    scratch = Path(tempfile.mkdtemp(prefix='chvm-inert-ls-', dir=runner))
    home = scratch / 'chvm'
    for path in (home, scratch / 'home', scratch / 'tmp'):
        path.mkdir(mode=0o700)
    node = Path(sys.argv[1]).resolve(strict=True)
    cli = Path(sys.argv[2]).resolve(strict=True)
    need(cli.name == 'cli.cjs', 'Expected the checked-out bundled CLI.')
    app = home / 'installs' / (VERSION + '.app')
    executable = app / 'Contents' / 'MacOS' / 'Chromium'
    executable.parent.mkdir(mode=0o700, parents=True)
    nonce = secrets.token_hex(16)
    import plistlib
    (app / 'Contents' / 'Info.plist').write_bytes(plistlib.dumps({
        'CFBundleExecutable': 'Chromium',
        'CFBundleIdentifier': 'local.chvm.inert-launchservices.' + nonce,
        'CFBundleName': 'chvm Inert Zero-Window Fixture',
        'CFBundlePackageType': 'APPL',
        'CFBundleVersion': '1',
        'LSUIElement': True,
    }))
    source = scratch / 'fixture.m'
    source.write_text(NATIVE_SOURCE.replace('@NONCE@', nonce), encoding='utf8')
    env = {
        'PATH': f'{node.parent}:/usr/bin:/bin', 'HOME': str(scratch / 'home'),
        'TMPDIR': str(scratch / 'tmp'), 'CHVM_HOME': str(home),
        'CHVM_DISABLE_UPDATE_CHECK': '1', 'CHVM_ERROR_REPORTING': '0',
        'CHVM_TELEMETRY': 'off', 'NO_COLOR': '1', 'LC_ALL': 'C',
    }
    call(['/usr/bin/xcrun', 'clang', '-fobjc-arc', '-framework', 'AppKit',
          str(source), '-o', str(executable)], env, 45, 'Inert native fixture build')
    call(['/usr/bin/codesign', '--verify', '--strict', str(executable)], env, 10, 'Stock executable signature check')
    arch = call(['/usr/bin/lipo', '-archs', str(executable)], env, 10, 'Fixture architecture check')
    need(arch.stdout.strip() == b'arm64', 'The inert executable must be arm64.')
    (home / 'installed.json').write_text(json.dumps({VERSION: {
        'path': str(app), 'revision': REVISION,
    }}), encoding='utf8')
    # The one launch dispatch; no preload, PATH interception, EAP override,
    # Rosetta, downloaded browser, visibility APIs or secondary launcher.
    start = time.monotonic()
    launched = call([str(node), str(cli), 'open', VERSION], env, 14, 'Single bundled CLI open')
    need(b'macOS accepted the launch request. Chromium startup is not verified.' in launched.stdout
         and b'Historical Chromium preview: use trusted local test pages' in launched.stderr,
         'Expected explicit dispatch-only CLI outcome and historical preview warning.')
    deadline = start + 18
    mp = re.compile(nonce.encode() + rb' ([1-9][0-9]{0,8}) 0\n')
    while time.monotonic() < deadline:
        profiles = list((home / 'profiles').iterdir())
        need(len(profiles) == 1 and profiles[0].name.startswith('preview-')
             and profiles[0].is_dir() and profiles[0].resolve() == profiles[0],
             'Expected exactly one canonical private preview profile.')
        try:
            value = marker_bytes(profiles[0] / MARKER)
        except FileNotFoundError:
            time.sleep(0.05)
            continue
        match = mp.fullmatch(value)
        # The app may still be finishing its one bounded write.
        if not match:
            time.sleep(0.05)
            continue
        pid = int(match.group(1))
        need(pid > 1 and pid != os.getpid(), 'Unexpected fixture process identity.')
        try:
            os.kill(pid, 0)  # Observe only the fixture's nonce-bound PID; never send a signal.
        except ProcessLookupError:
            cli_hash = hashlib.sha256(cli.read_bytes()).hexdigest()
            shutil.rmtree(scratch)
            print('Bundled CLI SHA-256:', cli_hash)
            print('One stock LaunchServices dispatch accepted; own window count 0; fixture exited; scratch removed.')
            return
        time.sleep(0.05)
    raise SystemExit('No bounded proof of a zero-window fixture and its exit. No retry; runner disposes scratch.')


if __name__ == '__main__':
    main()
