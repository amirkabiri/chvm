/* Research only. Operates on fixed synthetic names inside a caller-owned
 * disposable fixture directory. No CLI, user data, telemetry, or delivery. */
#define _DARWIN_C_SOURCE 1
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/attr.h>
#include <sys/file.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

static int supports_extended_acl(int fd) {
  struct statfs fs;
  struct attrlist attrs = {
    .bitmapcount = ATTR_BIT_MAP_COUNT,
    .volattr = ATTR_VOL_INFO | ATTR_VOL_CAPABILITIES
  };
  struct {
    uint32_t length;
    vol_capabilities_attr_t volume;
  } caps = {0};
  return fstatfs(fd, &fs) == 0 &&
    strcmp(fs.f_fstypename, "apfs") == 0 &&
    (fs.f_flags & MNT_LOCAL) && !(fs.f_flags & MNT_IGNORE_OWNERSHIP) &&
    fgetattrlist(fd, &attrs, &caps, sizeof(caps), 0) == 0 &&
    caps.length == sizeof(caps) &&
    (caps.volume.valid[VOL_CAPABILITIES_INTERFACES] & VOL_CAP_INT_EXTENDED_SECURITY) &&
    (caps.volume.capabilities[VOL_CAPABILITIES_INTERFACES] & VOL_CAP_INT_EXTENDED_SECURITY);
}

static int private_fd(int fd, int directory, dev_t *device) {
  struct stat st;
  filesec_t security = filesec_init();
  if (security == NULL) return 0;
  int acl = -1;
  int ok = fstatx_np(fd, &st, security) == 0 &&
    filesec_query_property(security, FILESEC_ACL, &acl) == 0 && acl == 0 &&
    st.st_uid == getuid();
  filesec_free(security);
  if (!ok) return 0;
  if (directory) {
    if (!S_ISDIR(st.st_mode) || (st.st_mode & 07777) != 0700) return 0;
    *device = st.st_dev;
    return 1;
  }
  return S_ISREG(st.st_mode) && (st.st_mode & 07777) == 0600 &&
    st.st_dev == *device && st.st_nlink == 1 && st.st_size >= 0 && st.st_size <= 64;
}

/* Cooperating processes only. Never unlink or replace the lock inode. */
static int take_lock(int root, dev_t device) {
  int fd = openat(root, "lock", O_RDWR | O_CREAT | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) return -1;
  struct stat st;
  int busy = 0;
  if (private_fd(fd, 0, &device) && fstat(fd, &st) == 0 && st.st_size == 0) {
    if (flock(fd, LOCK_EX | LOCK_NB) == 0) return fd;
    busy = errno == EWOULDBLOCK;
  }
  (void)close(fd);
  return busy ? -2 : -1;
}

static const char fragment[] = "incomplete";
static int clear_fixture_fragment(int root, dev_t device) {
  int fd = openat(root, "staging", O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return errno == ENOENT;
  // Only the exact, test-only partial literal can be discarded. This does
  // not decide how to recognize and recover real abandoned records.
  char bytes[sizeof(fragment)];
  struct stat held, named;
  int valid = private_fd(fd, 0, &device) && fstat(fd, &held) == 0 &&
    held.st_size == (off_t)sizeof(fragment) - 1 &&
    read(fd, bytes, sizeof(bytes)) == (ssize_t)sizeof(fragment) - 1 &&
    memcmp(bytes, fragment, sizeof(fragment) - 1) == 0 &&
    fstatat(root, "staging", &named, AT_SYMLINK_NOFOLLOW) == 0 &&
    held.st_dev == named.st_dev && held.st_ino == named.st_ino;
  if (valid) valid = unlinkat(root, "staging", 0) == 0;
  return close(fd) == 0 && valid;
}

static int rotate(int root, const char *record, dev_t device, int hold) {
  const char *slot = "history";
  const char *stage = "staging";
  int old = openat(root, slot, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
  if (old < 0 && errno != ENOENT) return 0;
  if (old >= 0) {
    int valid = private_fd(old, 0, &device);
    if (close(old) != 0 || !valid) return 0;
  }
  if (!clear_fixture_fragment(root, device)) return 0;

  int fd = openat(root, stage, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) return 0;
  const char *payload = hold ? fragment : record;
  size_t len = strlen(payload);
  int ok = private_fd(fd, 0, &device) && write(fd, payload, len) == (ssize_t)len && fsync(fd) == 0;
  if (ok && hold) {
    puts("partial-stage-ready");
    if (fflush(stdout) == 0) {
      alarm(15);
      for (;;) pause();
    }
  }
  if (close(fd) != 0) ok = 0;
  if (ok && !hold && renameat(root, stage, root, slot) == 0) return 1;
  (void)unlinkat(root, stage, 0);
  return 0;
}

int main(int argc, char **argv) {
  if (argc != 3 || getuid() != geteuid()) return 2;
  int hold = strcmp(argv[2], "hold-partial") == 0;
  const char *receipt = strcmp(argv[2], "first") == 0 ? "synthetic-first\n" :
    strcmp(argv[2], "second") == 0 || hold ? "synthetic-second\n" : NULL;
  if (receipt == NULL) return 2;
  alarm(3); // A stuck contender fails the fixture instead of hanging.
  int fd = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return 3;
  dev_t device = 0;
  int lock_marker = supports_extended_acl(fd) && private_fd(fd, 1, &device) ? take_lock(fd, device) : -1;
  int ok = 0;
  if (lock_marker >= 0) {
    ok = rotate(fd, receipt, device, hold);
    if (close(lock_marker) != 0) ok = 0;
  }
  (void)close(fd);
  puts(ok ? "synthetic-rotation-ok" : lock_marker == -2 ? "synthetic-lock-busy" : "synthetic-rotation-refused");
  return ok ? 0 : lock_marker == -2 ? 5 : 4;
}
