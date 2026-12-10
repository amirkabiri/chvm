/* Maintainer research fixture only. It opens one synthetic directory read-only.
 * No daemon, storage adapter, path logging, permission changes or deployment. */
#define _DARWIN_C_SOURCE 1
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

static int inspect(int fd) {
  struct stat st;
  struct statfs fs;
  if (fstatfs(fd, &fs) != 0 ||
      strcmp(fs.f_fstypename, "apfs") != 0 ||
      !(fs.f_flags & MNT_LOCAL) || (fs.f_flags & MNT_IGNORE_OWNERSHIP)) {
    puts("unsupported-volume");
    return 3;
  }

  struct attrlist attrs = {
    .bitmapcount = ATTR_BIT_MAP_COUNT,
    .volattr = ATTR_VOL_INFO | ATTR_VOL_CAPABILITIES
  };
  struct {
    uint32_t length;
    vol_capabilities_attr_t volume;
  } capability = {0};
  if (fgetattrlist(fd, &attrs, &capability, sizeof(capability), 0) != 0 ||
      capability.length != sizeof(capability) ||
      !(capability.volume.valid[VOL_CAPABILITIES_INTERFACES] & VOL_CAP_INT_EXTENDED_SECURITY) ||
      !(capability.volume.capabilities[VOL_CAPABILITIES_INTERFACES] & VOL_CAP_INT_EXTENDED_SECURITY)) {
    puts("acl-capability-indeterminate");
    return 4;
  }
  filesec_t security = filesec_init();
  if (security == NULL) return 4;
  int present = -1;
  if (fstatx_np(fd, &st, security) != 0 ||
      filesec_query_property(security, FILESEC_ACL, &present) != 0) {
    filesec_free(security);
    puts("acl-indeterminate");
    return 4;
  }
  filesec_free(security);
  if (!S_ISDIR(st.st_mode) || st.st_uid != getuid() ||
      (st.st_mode & 0777) != 0700) {
    puts("unexpected-fixture-mode");
    return 5;
  }
  puts(present ? "acl-property-present" : "acl-property-absent");
  return 0;
}

int main(int argc, char **argv) {
  if (argc != 2 || getuid() != geteuid()) return 2;
  int fd = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) {
    puts("open-refused");
    return 6;
  }
  const int result = inspect(fd);
  close(fd);
  return result;
}
