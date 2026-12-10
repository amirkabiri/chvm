/* Research only: read-only classification of runner-owned directory paths.
 * Output contains only component depth and generic result, never a path. */
#define _DARWIN_C_SOURCE 1
#include <errno.h>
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

/* Metadata only. This does not admit paths for storage. */
static const char *entry_classes(acl_t acl) {
  if (acl == NULL || acl_valid(acl) != 0) return "acl-indeterminate";
  acl_entry_t entry;
  unsigned kinds = 0;
  int inheritable = 0;
  for (int i = 0; i <= 128; ++i) {
    errno = 0;
    if (acl_get_entry(acl, i == 0 ? ACL_FIRST_ENTRY : ACL_NEXT_ENTRY, &entry) != 0) {
      if (i == 0 || errno != EINVAL) return "acl-indeterminate";
      if (kinds == 1) return inheritable ? "acl-deny-inheritable" : "acl-deny-only";
      if (kinds == 2) return "acl-allow-only";
      if (kinds == 3) return "acl-mixed";
      return "acl-indeterminate";
    }
    acl_flagset_t flags;
    if (acl_get_flagset_np(entry, &flags) != 0) return "acl-indeterminate";
    const int file_inherit = acl_get_flag_np(flags, ACL_ENTRY_FILE_INHERIT);
    const int dir_inherit = acl_get_flag_np(flags, ACL_ENTRY_DIRECTORY_INHERIT);
    const int inherit_only = acl_get_flag_np(flags, ACL_ENTRY_ONLY_INHERIT);
    const int limit_inherit = acl_get_flag_np(flags, ACL_ENTRY_LIMIT_INHERIT);
    if (file_inherit < 0 || dir_inherit < 0 || inherit_only < 0 || limit_inherit < 0)
      return "acl-indeterminate";
    if (file_inherit || dir_inherit || inherit_only || limit_inherit) inheritable = 1;
    acl_tag_t kind;
    if (acl_get_tag_type(entry, &kind) != 0) return "acl-indeterminate";
    if (kind == ACL_EXTENDED_DENY) kinds |= 1;
    else if (kind == ACL_EXTENDED_ALLOW) kinds |= 2;
    else return "acl-indeterminate";
  }
  return "acl-indeterminate";
}

static const char *check(const int fd, const int final) {
  if (!supports_extended_acl(fd)) return "unverified-apfs";
  struct stat st;
  filesec_t security = filesec_init();
  if (security == NULL) return "acl-indeterminate";
  int acl = -1;
  int ok = fstatx_np(fd, &st, security) == 0 &&
    filesec_query_property(security, FILESEC_ACL, &acl) == 0;
  const char *classification = NULL;
  if (!ok) classification = "acl-indeterminate";
  else if (acl != 0) {
    acl_t entries = NULL;
    if (filesec_get_property(security, FILESEC_ACL, &entries) == 0) {
      classification = entry_classes(entries);
      if (entries != NULL) acl_free(entries);
    } else classification = "acl-indeterminate";
  }
  filesec_free(security);
  if (!ok) return "acl-indeterminate";
  if (!S_ISDIR(st.st_mode)) return "not-directory";
  if (final) {
    if (st.st_uid != getuid() || (st.st_mode & 07777) != 0700) return "unsafe-final-mode-or-owner";
    return classification;
  }
  if (st.st_uid != 0 && st.st_uid != getuid()) return "unsafe-ancestor-owner";
  if ((st.st_mode & 0022) && (st.st_uid != 0 || !(st.st_mode & S_ISVTX)))
    return "unsafe-ancestor-mode";
  return classification;
}

/* Open the next directory descriptor only after safety checks on the current
 * one, and never open a slot, write history, or change ACLs. */
static const char *observe(const int fd, const int final, const unsigned depth) {
  const char *why = check(fd, final);
  if (!final && why != NULL && strcmp(why, "acl-deny-only") == 0) {
    printf("observed:%u:non-inheriting-deny-only\n", depth);
    return NULL;
  }
  return why;
}

static int classify(char *path, int fd) {
  unsigned depth = 0;
  const char *why = observe(fd, 0, depth);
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
    why = observe(fd, path == NULL, depth);
    if (path == NULL) break;
  }
  close(fd);
  if (why == NULL) {
    puts("observation-complete");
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
