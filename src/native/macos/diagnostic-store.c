/* macOS local diagnostic storage candidate; not packaged or invoked yet. */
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
#include <time.h>
#include "diagnostic-record.h"
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

/* Cache only positive capability replies for the same volume during this
 * short-lived helper process. Every opened handle still checks its own
 * filesystem id, local/ownership mount flags and descriptor ACL. */
static fsid_t tested_volumes[4];
static size_t tested_volume_count;

static int supports_extended_acl(int fd) {
  struct statfs fs;
  if (fstatfs(fd, &fs) != 0 || strcmp(fs.f_fstypename, "apfs") != 0 ||
      !(fs.f_flags & MNT_LOCAL) || (fs.f_flags & MNT_IGNORE_OWNERSHIP)) return 0;
  for (size_t i = 0; i < tested_volume_count; ++i) {
    if (memcmp(&fs.f_fsid, &tested_volumes[i], sizeof(fs.f_fsid)) == 0) return 1;
  }
  struct attrlist attrs = {
    .bitmapcount = ATTR_BIT_MAP_COUNT,
    .volattr = ATTR_VOL_INFO | ATTR_VOL_CAPABILITIES
  };
  struct {
    uint32_t length;
    vol_capabilities_attr_t volume;
  } caps = {0};
  const int ok = fgetattrlist(fd, &attrs, &caps, sizeof(caps), 0) == 0 &&
    caps.length == sizeof(caps) &&
    (caps.volume.valid[VOL_CAPABILITIES_INTERFACES] & VOL_CAP_INT_EXTENDED_SECURITY) &&
    (caps.volume.capabilities[VOL_CAPABILITIES_INTERFACES] & VOL_CAP_INT_EXTENDED_SECURITY);
  if (ok && tested_volume_count < sizeof(tested_volumes) / sizeof(tested_volumes[0])) {
    tested_volumes[tested_volume_count++] = fs.f_fsid;
  }
  return ok;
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
#define STORE "command-diagnostics-macos-v1"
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
  return w->count > 0 &&
    fstat(w->fd[w->count], &home) == 0 && home.st_uid == getuid();
}
static int current_walk(const struct walk *w, int store) {
  if (!safe_directory(w->fd[0], 0)) return 0;
  for (size_t i = 0; i < w->count; ++i) {
    if (!safe_directory(w->fd[i + 1], 0) || !linked(w->fd[i], w->name[i], w->fd[i + 1])) return 0;
  }
  return store < 0 || (safe_directory(store, 1) && linked(w->fd[w->count], STORE, store));
}

#define STAGE "next.pending"
#define MAX_AGE (24 * 60 * 60)
#define SLOT_COUNT CHVM_MAX_WIRE_RECORDS

struct row {
  struct timespec modified;
  size_t len;
  char bytes[CHVM_MAX_WIRE_RECORD + 1];
};

static int stat_same_file(const struct stat *a, const struct stat *b) {
  return S_ISREG(b->st_mode) && b->st_nlink == 1 &&
    a->st_dev == b->st_dev && a->st_ino == b->st_ino;
}
static int still_named(int root, const char *name, const struct stat *held) {
  struct stat named;
  return fstatat(root, name, &named, AT_SYMLINK_NOFOLLOW) == 0 && stat_same_file(held, &named);
}
static int before(const struct timespec *a, const struct timespec *b) {
  return a->tv_sec < b->tv_sec || (a->tv_sec == b->tv_sec && a->tv_nsec < b->tv_nsec);
}
static int recent(const struct timespec *t, const struct timespec *now) {
  return !before(now, t) &&
    (now->tv_sec - t->tv_sec < MAX_AGE ||
     (now->tv_sec - t->tv_sec == MAX_AGE && now->tv_nsec < t->tv_nsec));
}
static void pick_name(unsigned i, char out[8]) {
  memcpy(out, "slot-00", 8);
  out[5] = (char)('0' + i / 10u);
  out[6] = (char)('0' + i % 10u);
}
static int inspect_row(int root, const char *name, dev_t device, struct row *row) {
  int fd = openat(root, name, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return errno == ENOENT ? 0 : -1;
  struct stat st, after;
  int ok = private_fd(fd, 0, &device) && fstat(fd, &st) == 0;
  ssize_t bytes = ok ? pread(fd, row->bytes, sizeof(row->bytes), 0) : -1;
  ok = ok && bytes > 0 && bytes == st.st_size && chvm_valid_wire_record(row->bytes, (size_t)bytes) &&
    fstat(fd, &after) == 0 && stat_same_file(&st, &after) && after.st_size == st.st_size &&
    !before(&st.st_mtimespec, &after.st_mtimespec) && !before(&after.st_mtimespec, &st.st_mtimespec);
  if (close(fd) != 0 || !ok) return -1;
  row->len = (size_t)bytes;
  row->modified = st.st_mtimespec;
  return 1;
}
static int compare_rows(const void *a, const void *b) {
  const struct row *ra = a, *rb = b;
  return before(&ra->modified, &rb->modified) - before(&rb->modified, &ra->modified);
}
static int list_rows(const struct walk *w, int root, dev_t device) {
  struct timespec now;
  if (clock_gettime(CLOCK_REALTIME, &now) != 0) return 0;
  struct row data[SLOT_COUNT];
  size_t count = 0;
  for (unsigned i = 0; i < SLOT_COUNT; ++i) {
    char name[8];
    pick_name(i, name);
    struct row candidate;
    const int got = inspect_row(root, name, device, &candidate);
    if (got < 0) return 0;
    if (got > 0 && recent(&candidate.modified, &now)) data[count++] = candidate;
  }
  if (!current_walk(w, root)) return 0;
  qsort(data, count, sizeof(data[0]), compare_rows);
  for (size_t i = 0; i < count; ++i) {
    if (fwrite(data[i].bytes, 1, data[i].len, stdout) != data[i].len) return 0;
  }
  return fflush(stdout) == 0;
}

/* The private, helper-owned storage directory has exactly one reserved stage.
 * Only a locked writer can clear an abandoned stage, never a reader. Refuse
 * anything that is not our private, bounded, ACL-free regular file. */
static int clear_stage(int root, dev_t device) {
  int fd = openat(root, STAGE, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return errno == ENOENT;
  struct stat st;
  const int ok = private_fd(fd, 0, &device) && fstat(fd, &st) == 0 && still_named(root, STAGE, &st) &&
    unlinkat(root, STAGE, 0) == 0;
  return close(fd) == 0 && ok;
}
static int slot_snapshot(int root, const char *name, dev_t device, struct stat *slot) {
  if (fstatat(root, name, slot, AT_SYMLINK_NOFOLLOW) != 0) return errno == ENOENT ? 0 : -1;
  return S_ISREG(slot->st_mode) && (slot->st_mode & 07777) == 0600 &&
    slot->st_uid == getuid() && slot->st_dev == device && slot->st_nlink == 1 &&
    slot->st_size > 0 && slot->st_size <= CHVM_MAX_WIRE_RECORD ? 1 : -1;
}
static int put_row(const struct walk *w, int root, dev_t device, const char *record, size_t len) {
  int empty = -1, oldest = -1;
  struct stat victim = {0};
  for (unsigned i = 0; i < SLOT_COUNT; ++i) {
    char name[8];
    struct stat snapshot;
    pick_name(i, name);
    const int got = slot_snapshot(root, name, device, &snapshot);
    if (got < 0) return 0;
    if (got == 0) {
      if (empty < 0) empty = (int)i;
    } else if (oldest < 0 || before(&snapshot.st_mtimespec, &victim.st_mtimespec)) {
      oldest = (int)i;
      victim = snapshot;
    }
  }
  int target = empty >= 0 ? empty : oldest;
  if (target < 0 || !current_walk(w, root)) return 0;
  char name[8];
  pick_name((unsigned)target, name);
  // Unselected slots supply only ordering metadata inside a private directory.
  // The replacement target still needs the full open-fd ACL and record check.
  if (empty < 0) {
    struct row row;
    if (inspect_row(root, name, device, &row) != 1 || !still_named(root, name, &victim)) return 0;
  }
  if (!clear_stage(root, device)) return 0;
  int fd = openat(root, STAGE, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) return 0;
  struct stat stage, now;
  const int owned = private_fd(fd, 0, &device) && fstat(fd, &stage) == 0;
  const int ok = owned && write(fd, record, len) == (ssize_t)len && fsync(fd) == 0 &&
      still_named(root, STAGE, &stage) && current_walk(w, root) &&
      (empty < 0 ? still_named(root, name, &victim) : slot_snapshot(root, name, device, &now) == 0) &&
      renameat(root, STAGE, root, name) == 0;
  if (!ok && owned && still_named(root, STAGE, &stage)) (void)unlinkat(root, STAGE, 0);
  return close(fd) == 0 && ok;
}

int main(int argc, char **argv) {
  if (argc != 3 || getuid() == 0 || getuid() != geteuid() ||
      argv[2][0] != '/' || strlen(argv[2]) > 4096) return 2;
#ifdef CHVM_PRIVATE_DIAG_PHASE_PROOF
  /* A parse-only control for this private measurement build. Never activate
   * this operation in ordinary compiler, package, or release paths. */
  const int parse_only = strcmp(argv[1], "parse-only-v1") == 0;
#else
  const int parse_only = 0;
#endif
  const int write_mode = strcmp(argv[1], "write-v1") == 0 || parse_only;
  if (!write_mode && strcmp(argv[1], "read-v1") != 0) return 2;
  (void)umask(077);
  alarm(1); /* Parent still imposes its own bounded wait. */
  char input[CHVM_MAX_WIRE_RECORD + 1];
  size_t bytes = 0;
  if (write_mode) {
    while (bytes < sizeof(input)) {
      const ssize_t n = read(STDIN_FILENO, input + bytes, sizeof(input) - bytes);
      if (n < 0) return 2;
      if (n == 0) break;
      bytes += (size_t)n;
    }
    if (!chvm_valid_wire_record(input, bytes)) return 2;
    if (parse_only) return 0;
  }
  char *path = strdup(argv[2] + 1);
  if (path == NULL) return 2;
  struct walk w = {0};
  w.fd[0] = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (w.fd[0] < 0) {
    free(path);
    return 2;
  }
  int ok = 0;
  if (open_home(&w, path) && current_walk(&w, -1)) {
    int home = w.fd[w.count];
    int store = openat(home, STORE, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (store < 0 && errno == ENOENT) {
      if (!write_mode) ok = 1;
      else if (mkdirat(home, STORE, 0700) == 0 || errno == EEXIST) {
        store = openat(home, STORE, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
      }
    }
    if (store >= 0) {
      struct stat h;
      dev_t device = 0;
      if (current_walk(&w, store) && private_fd(store, 1, &device) &&
          fstat(home, &h) == 0 && h.st_dev == device) {
        if (!write_mode) ok = list_rows(&w, store, device);
        else {
          int lock = take_lock(store, device);
          if (lock >= 0) {
            ok = put_row(&w, store, device, input, bytes);
            (void)close(lock);
          }
        }
      }
      (void)close(store);
    }
  }
  for (size_t n = w.count + 1; n > 0; --n) (void)close(w.fd[n - 1]);
  free(path);
  return ok ? 0 : 4;
}
