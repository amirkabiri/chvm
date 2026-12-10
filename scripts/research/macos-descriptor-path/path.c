/* Research only: read-only classification of runner-owned directory paths.
 * Output contains only component depth and generic result, never a path. */
#define _DARWIN_C_SOURCE 1
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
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

static const char *check(const int fd, const int final) {
  if (!supports_extended_acl(fd)) return "unverified-apfs";
  struct stat st;
  filesec_t security = filesec_init();
  if (security == NULL) return "acl-indeterminate";
  int acl = -1;
  int ok = fstatx_np(fd, &st, security) == 0 &&
    filesec_query_property(security, FILESEC_ACL, &acl) == 0;
  filesec_free(security);
  if (!ok) return "acl-indeterminate";
  if (acl != 0) return "acl-present";
  if (!S_ISDIR(st.st_mode)) return "not-directory";
  if (final)
    return st.st_uid == getuid() && (st.st_mode & 07777) == 0700 ? NULL : "unsafe-final-mode-or-owner";
  if (st.st_uid != 0 && st.st_uid != getuid()) return "unsafe-ancestor-owner";
  if ((st.st_mode & 0022) && (st.st_uid != 0 || !(st.st_mode & S_ISVTX)))
    return "unsafe-ancestor-mode";
  return NULL;
}

static int classify(char *path, int fd) {
  unsigned depth = 0;
  const char *why = check(fd, 0);
  while (why == NULL) {
    char *part = strsep(&path, "/");
    ++depth;
    if (depth > 64 || part == NULL || !*part ||
        strcmp(part, ".") == 0 || strcmp(part, "..") == 0) {
      why = "invalid-component";
      break;
    }
    int next = openat(fd, part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (next < 0) {
      why = "open-refused";
      break;
    }
    close(fd);
    fd = next;
    why = check(fd, path == NULL);
    if (path == NULL) break;
  }
  close(fd);
  if (why == NULL) {
    puts("admitted");
    return 0;
  }
  printf("refused:%u:%s\n", depth, why);
  return 3;
}

int main(int argc, char **argv) {
  if (getuid() != geteuid()) return 2;
  const char *root = "/";
  const char *path = NULL;
  if (argc == 2 && argv[1][0] == '/') path = argv[1] + 1;
  // This form is for isolating synthetic negatives from the runner's layout.
  else if (argc == 4 && strcmp(argv[1], "--synthetic-base") == 0) {
    root = argv[2];
    path = argv[3];
  }
  if (path == NULL || strlen(path) > 4096) return 2;
  char *parts = strdup(path);
  if (parts == NULL) return 2;
  int fd = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) {
    free(parts);
    return 2;
  }
  int result = classify(parts, fd);
  free(parts);
  return result;
}
