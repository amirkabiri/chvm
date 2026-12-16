/* Separate #344 inert fixture. No materializer, rename, browser or link-text read. */
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <unistd.h>

static void need(int ok, const char *reason) {
  if (!ok) {
    fprintf(stderr, "Inert held-link fixture refused: %s\n", reason);
    exit(1);
  }
}

static int same(const struct stat *a, const struct stat *b) {
  return a->st_dev == b->st_dev && a->st_ino != 0 && a->st_ino == b->st_ino &&
         a->st_mode == b->st_mode && a->st_uid == b->st_uid && a->st_gid == b->st_gid &&
         a->st_nlink == b->st_nlink;
}

static int new_file(int root, const char *name) {
  return openat(root, name, O_WRONLY | O_CLOEXEC | O_NOFOLLOW | O_CREAT | O_EXCL, 0600);
}

static int no_acl(int fd, const struct stat *identity, const char *kind) {
  filesec_t sec = filesec_init();
  need(sec != NULL, "filesec allocation");
  struct stat seen;
  acl_t acl = NULL;
  int present = -1;
  errno = 0;
  int rx = fstatx_np(fd, &seen, sec), stat_errno = rx < 0 ? errno : 0;
  int query = -1, get = 0, acl_errno = 0;
  int matched = rx == 0 && same(&seen, identity);
  if (matched) {
    query = filesec_query_property(sec, FILESEC_ACL, &present);
    errno = 0;
    get = filesec_get_property(sec, FILESEC_ACL, &acl);
    acl_errno = get < 0 ? errno : 0;
  }
  printf("%s fstatx identity=%s errno=%d; ACL query=%d present=%d get=%d errno=%d\n",
         kind, matched ? "same" : "unverified", stat_errno, query, present, get, acl_errno);
  int ok = matched && query == 0 && present == 0 && get == -1 && acl_errno == ENOENT && acl == NULL;
  if (acl != NULL) acl_free(acl);
  filesec_free(sec);
  return ok;
}

static int verify_link(int root, const char *name, const char *kind, const struct stat *target) {
  struct stat before, held, after;
  need(fstatat(root, name, &before, AT_SYMLINK_NOFOLLOW) == 0 &&
       before.st_mode == (S_IFLNK | 0700) && before.st_uid == getuid() && before.st_nlink == 1,
       "independent link metadata");
  /* Only this inert single basename under the held parent: O_SYMLINK selects the final link itself. */
  int fd = openat(root, name, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_SYMLINK);
  if (fd < 0) fprintf(stderr, "%s link open errno=%d\n", kind, errno);
  need(fd >= 0, "held symlink open");
  need(fstat(fd, &held) == 0 && same(&before, &held) && S_ISLNK(held.st_mode),
       "held link differs from before no-follow stat");
  if (target != NULL)
    need(held.st_dev == target->st_dev && held.st_ino != target->st_ino && S_ISREG(target->st_mode),
         "relative link is not distinct from its real target");
  int acl_ok = no_acl(fd, &held, kind);
  need(fstatat(root, name, &after, AT_SYMLINK_NOFOLLOW) == 0 && same(&held, &after),
       "held link differs from after no-follow stat");
  need(close(fd) == 0, "held descriptor close");
  printf("%s symlink: held and no-follow identities matched\n", kind);
  return acl_ok;
}

int main(int argc, char **argv) {
  need(argc == 2 && getuid() != 0 && getuid() == geteuid(), "non-root scratch only");
  int root = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  need(root >= 0, "open private root");
  struct stat base, target, regular, held_regular;
  struct statfs fs;
  need(fstat(root, &base) == 0 && base.st_uid == getuid() &&
       base.st_mode == (S_IFDIR | 0700), "private root identity");
  need(fstatfs(root, &fs) == 0 && strcmp(fs.f_fstypename, "apfs") == 0, "stock scratch not APFS");
  puts("Held scratch filesystem: APFS");
  int target_fd = new_file(root, "target"), regular_fd = new_file(root, "ordinary");
  need(target_fd >= 0 && regular_fd >= 0, "create inert file controls");
  need(fstat(target_fd, &target) == 0 && fstat(regular_fd, &regular) == 0 &&
       target.st_mode == (S_IFREG | 0600) && regular.st_mode == (S_IFREG | 0600) &&
       target.st_ino != regular.st_ino, "distinct regular controls");
  need(close(target_fd) == 0 && close(regular_fd) == 0, "close inert file controls");
  need(symlinkat("target", root, "relative") == 0 &&
       symlinkat("missing", root, "dangling") == 0, "create fixed scratch links");
  errno = 0;
  need(fstatat(root, "missing", &held_regular, AT_SYMLINK_NOFOLLOW) == -1 && errno == ENOENT,
       "dangling target absent");
  int plain = openat(root, "ordinary", O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_SYMLINK);
  need(plain >= 0 && fstat(plain, &held_regular) == 0 && same(&regular, &held_regular) &&
       !S_ISLNK(held_regular.st_mode), "ordinary file must not classify as a held link");
  need(close(plain) == 0, "ordinary control close");
  puts("Ordinary control: same regular inode; excluded by link classifier");
  int relative_acl = verify_link(root, "relative", "relative", &target);
  int dangling_acl = verify_link(root, "dangling", "dangling", NULL);
  need(close(root) == 0, "close private root");
  puts("No link-text descriptor API was exercised; no browser, package or materializer involved.");
  need(relative_acl && dangling_acl, "held link ACL absence not established");
  return 0;
}
