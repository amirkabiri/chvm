/* Research only: combined held-path and fixed-literal write proof. */
#define _DARWIN_C_SOURCE 1
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/attr.h>
#include <sys/file.h>
#include <signal.h>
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

#define STEPS 64
#define STORE "command-diagnostics"
struct walk {
  int fd[STEPS + 1];
  char *name[STEPS];
  size_t count;
};

static int safe_directory(int fd, int final) {
  const char *why = check(fd, final);
  return why == NULL || (!final && strcmp(why, "acl-deny-only") == 0);
}
static int linked(int parent, const char *name, int child) {
  struct stat held, current;
  return fstat(child, &held) == 0 &&
    fstatat(parent, name, &current, AT_SYMLINK_NOFOLLOW) == 0 &&
    S_ISDIR(current.st_mode) && held.st_dev == current.st_dev && held.st_ino == current.st_ino;
}
static int open_home(struct walk *w, char *path) {
  if (!safe_directory(w->fd[0], 0)) return 0;
  char *part;
  while ((part = strsep(&path, "/")) != NULL) {
    if (w->count == STEPS || !*part || strcmp(part, ".") == 0 || strcmp(part, "..") == 0) return 0;
    int next = openat(w->fd[w->count], part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (next < 0) return 0;
    w->name[w->count] = part;
    w->fd[++w->count] = next;
    if (!safe_directory(next, 0)) return 0;
  }
  struct stat home;
  return w->count > 0 && strcmp(w->name[w->count - 1], ".chvm-synthetic") == 0 &&
    fstat(w->fd[w->count], &home) == 0 && home.st_uid == getuid();
}
static int current_walk(const struct walk *w, int store) {
  if (!safe_directory(w->fd[0], 0)) return 0;
  for (size_t i = 0; i < w->count; ++i) {
    if (!safe_directory(w->fd[i + 1], 0) || !linked(w->fd[i], w->name[i], w->fd[i + 1])) return 0;
  }
  return store < 0 || (safe_directory(store, 1) && linked(w->fd[w->count], STORE, store));
}
static int rotate(int root, const char *record, dev_t device, const struct walk *w, int stop) {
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
  size_t len = strlen(record);
  int ok = private_fd(fd, 0, &device) && write(fd, record, len) == (ssize_t)len && fsync(fd) == 0;
  if (ok && stop) {
    puts("stage-ready");
    ok = fflush(stdout) == 0 && raise(SIGSTOP) == 0;
  }
  if (close(fd) != 0) ok = 0;
  if (ok && current_walk(w, root) && renameat(root, stage, root, slot) == 0) return 1;
  (void)unlinkat(root, stage, 0);
  return 0;
}


int main(int argc, char **argv) {
  if (argc != 3 || getuid() == 0 || getuid() != geteuid() || argv[1][0] != '/' ||
      strlen(argv[1]) > 4096) return 2;
  const int stop = strcmp(argv[2], "stop-before-publish") == 0;
  const char *record = strcmp(argv[2], "first") == 0 ? "synthetic-first\n" :
    strcmp(argv[2], "second") == 0 || stop ? "synthetic-second\n" : NULL;
  if (record == NULL) return 2;
  alarm(15);
  char *path = strdup(argv[1] + 1);
  if (!path) return 2;
  struct walk w = {0};
  w.fd[0] = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (w.fd[0] < 0) {
    free(path);
    return 2;
  }
  int did_write = 0;
  if (open_home(&w, path) && current_walk(&w, -1)) {
    int home = w.fd[w.count];
    int store = openat(home, STORE, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (store < 0 && errno == ENOENT &&
        (mkdirat(home, STORE, 0700) == 0 || errno == EEXIST)) {
      store = openat(home, STORE, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    }
    if (store >= 0) {
      struct stat h;
      dev_t device = 0;
      if (current_walk(&w, store) && private_fd(store, 1, &device) &&
          fstat(home, &h) == 0 && h.st_dev == device) {
        int lock = take_lock(store, device);
        if (lock >= 0) {
          did_write = current_walk(&w, store) && rotate(store, record, device, &w, stop);
          (void)close(lock);
        }
      }
      (void)close(store);
    }
  }
  for (size_t n = w.count + 1; n > 0; --n) (void)close(w.fd[n - 1]);
  free(path);
  puts(did_write ? "synthetic-write-ok" : "synthetic-write-refused");
  return did_write ? 0 : 4;
}
