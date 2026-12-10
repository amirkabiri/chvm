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

static int rotate(int root, const char *receipt, dev_t device) {
  const char *slot = "history";
  const char *stage = "staging";
  int old = openat(root, slot, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
  if (old < 0 && errno != ENOENT) return 0;
  if (old >= 0) {
    int valid = private_fd(old, 0, &device);
    if (close(old) != 0 || !valid) return 0;
  }

  int fd = openat(root, stage, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) return 0;
  size_t len = strlen(receipt);
  int ok = private_fd(fd, 0, &device) &&
    write(fd, receipt, len) == (ssize_t)len && fsync(fd) == 0;
  if (close(fd) != 0) ok = 0;
  // This fixture has one writer and assumes no other process with the same UID.
  if (ok && renameat(root, stage, root, slot) == 0) return 1;
  (void)unlinkat(root, stage, 0);
  return 0;
}

int main(int argc, char **argv) {
  if (argc != 3 || getuid() != geteuid()) return 2;
  const char *receipt = NULL;
  if (strcmp(argv[2], "first") == 0) receipt = "synthetic-first\n";
  if (strcmp(argv[2], "second") == 0) receipt = "synthetic-second\n";
  if (receipt == NULL) return 2;
  int fd = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return 3;
  dev_t device = 0;
  int ok = supports_extended_acl(fd) && private_fd(fd, 1, &device) &&
    rotate(fd, receipt, device);
  (void)close(fd);
  puts(ok ? "synthetic-rotation-ok" : "synthetic-rotation-refused");
  return ok ? 0 : 4;
}
