/* One inert Darwin-arm64 namespace transaction; never product storage. */
#if !defined(__APPLE__) || !defined(__aarch64__)
#error "This fixture requires native Darwin arm64."
#endif
#include <sys/acl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/stdio.h>
#include <sys/wait.h>
#include <errno.h>
#include <fcntl.h>
#include <membership.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <uuid/uuid.h>

static const char payload[] = "synthetic payload\n";
static const char receipt[] = "{\"fixture\":true}\n";
static const char sentinel[] = "ordinary unchanged\n";

static void need(bool ok, const char *why) {
  if (!ok) { fprintf(stderr, "fixture refused: %s\n", why); exit(1); }
}

static bool no_acl(int fd) {
  filesec_t sec = filesec_init();
  if (sec == NULL) return false;
  struct stat attributes;
  acl_t acl = NULL;
  bool ok = false;
  if (fstatx_np(fd, &attributes, sec) == 0) {
    errno = 0;
    int rc = filesec_get_property(sec, FILESEC_ACL, &acl);
    /* A successful descriptor read must report that the ACL property is absent. */
    ok = rc == -1 && errno == ENOENT;
  }
  if (acl != NULL) acl_free(acl);
  filesec_free(sec);
  return ok;
}

static bool private_node(int fd, bool directory) {
  struct stat st;
  return fstat(fd, &st) == 0 && st.st_uid == geteuid() &&
         (st.st_mode & 07777) == (directory ? 0700 : 0600) &&
         (directory ? S_ISDIR(st.st_mode) : (S_ISREG(st.st_mode) && st.st_nlink == 1)) &&
         no_acl(fd);
}

static bool same_mount(int a, int b) {
  struct stat sa, sb;
  struct statfs ma, mb;
  return fstat(a, &sa) == 0 && fstat(b, &sb) == 0 && sa.st_dev == sb.st_dev &&
         fstatfs(a, &ma) == 0 && fstatfs(b, &mb) == 0 &&
         (ma.f_flags & MNT_LOCAL) != 0 && (mb.f_flags & MNT_LOCAL) != 0 &&
         memcmp(&ma.f_fsid, &mb.f_fsid, sizeof ma.f_fsid) == 0 &&
         strcmp(ma.f_mntonname, mb.f_mntonname) == 0;
}

static bool distinct(int a, int b) {
  struct stat sa, sb;
  return fstat(a, &sa) == 0 && fstat(b, &sb) == 0 &&
         (sa.st_dev != sb.st_dev || sa.st_ino != sb.st_ino);
}

static bool same_name(int parent, const char *name, int fd) {
  struct stat at, held;
  return fstatat(parent, name, &at, AT_SYMLINK_NOFOLLOW) == 0 &&
         fstat(fd, &held) == 0 && (at.st_mode & S_IFMT) == (held.st_mode & S_IFMT) &&
         at.st_dev == held.st_dev && at.st_ino == held.st_ino;
}

static bool absent(int parent, const char *name) {
  struct stat st;
  return fstatat(parent, name, &st, AT_SYMLINK_NOFOLLOW) == -1 && errno == ENOENT;
}

static int held_dir(int parent, const char *name) {
  int fd = openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  need(fd >= 0 && private_node(fd, true) && same_mount(parent, fd) &&
       same_name(parent, name, fd) && distinct(parent, fd), "private held directory");
  return fd;
}

static int new_dir(int parent, const char *name) {
  need(mkdirat(parent, name, 0700) == 0, "create fixed new directory");
  return held_dir(parent, name);
}

static void put(int parent, const char *name, const char *data) {
  int fd = openat(parent, name, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC, 0600);
  const size_t n = strlen(data);
  need(fd >= 0 && private_node(fd, false) && same_mount(parent, fd) &&
       same_name(parent, name, fd), "create fixed inert file");
  need(write(fd, data, n) == (ssize_t)n && close(fd) == 0, "write exact inert bytes");
}

static bool bytes(int parent, const char *name, const char *expected) {
  int fd = openat(parent, name, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return false;
  char readback[128];
  const size_t n = strlen(expected);
  ssize_t count = -1;
  if (n < sizeof readback && private_node(fd, false) && same_mount(parent, fd) &&
      same_name(parent, name, fd)) count = pread(fd, readback, n + 1, 0);
  close(fd);
  return count == (ssize_t)n && memcmp(readback, expected, n) == 0;
}

static int stage(int preview, const char *name) {
  int fd = new_dir(preview, name);
  put(fd, "payload", payload);
  put(fd, "receipt", receipt);
  return fd;
}

enum outcome { MOVED, REFUSED, EXISTS };
static enum outcome publish(int root, int preview, const char *from, int staged, const char *to) {
  if (!private_node(root, true) || !private_node(preview, true) ||
      !private_node(staged, true) || !same_mount(root, preview) ||
      !same_mount(preview, staged) || !same_name(root, "preview", preview) ||
      !same_name(preview, from, staged) ||
      !bytes(staged, "payload", payload) || !bytes(staged, "receipt", receipt))
    return REFUSED;
  /* Point-in-time admission, not a same-UID race or ABA defense. */
  if (renameatx_np(preview, from, preview, to, RENAME_EXCL) != 0) {
    if (errno == EEXIST) return EXISTS;
    need(false, "descriptor-relative exclusive directory rename");
  }
  need(absent(preview, from) && same_name(preview, to, staged), "published inode mismatch");
  return MOVED;
}

static void nontrivial_acl(int fd) {
  uuid_t id;
  acl_t acl = acl_init(1);
  acl_entry_t entry;
  acl_permset_t permissions;
  need(acl != NULL && mbr_uid_to_uuid(geteuid(), id) == 0 &&
       acl_create_entry(&acl, &entry) == 0 &&
       acl_set_tag_type(entry, ACL_EXTENDED_ALLOW) == 0 &&
       acl_set_qualifier(entry, id) == 0 &&
       acl_get_permset(entry, &permissions) == 0 &&
       acl_add_perm(permissions, ACL_LIST_DIRECTORY) == 0 &&
       acl_set_permset(entry, permissions) == 0 &&
       acl_set_fd_np(fd, acl, ACL_TYPE_EXTENDED) == 0, "synthetic owner-only ACL");
  acl_free(acl);
  struct stat st;
  need(fstat(fd, &st) == 0 && (st.st_mode & 07777) == 0700 && !no_acl(fd),
       "ACL must be detectable with unchanged private mode");
}

int main(void) {
  umask(077);
  need(getuid() == geteuid() && geteuid() != 0, "non-root disposable fixture");
  int root = open(".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  need(root >= 0 && private_node(root, true), "private scratch root");
  int ordinary = new_dir(root, "ordinary");
  int preview = new_dir(root, "preview");
  need(distinct(ordinary, preview) && same_mount(ordinary, preview), "distinct same-mount siblings");
  put(ordinary, "sentinel", sentinel);
  int sent = openat(ordinary, "sentinel", O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  need(sent >= 0, "hold ordinary sentinel");

  int occupied = new_dir(preview, "occupied");
  /* Empty so a plain replace-capable rename would not satisfy this test. */
  int staged = stage(preview, "stage-occupied");
  need(publish(root, preview, "stage-occupied", staged, "occupied") == EXISTS &&
       same_name(preview, "occupied", occupied) &&
       absent(occupied, "payload") && absent(occupied, "receipt") &&
       same_name(preview, "stage-occupied", staged), "no-replace destination");
  close(staged); close(occupied);

  staged = new_dir(preview, "stage-incomplete");
  put(staged, "payload", payload);
  need(publish(root, preview, "stage-incomplete", staged, "published-incomplete") == REFUSED &&
       absent(preview, "published-incomplete") && same_name(preview, "stage-incomplete", staged),
       "missing receipt refusal");
  put(staged, "receipt", "mismatched inert receipt\n");
  need(publish(root, preview, "stage-incomplete", staged, "published-incomplete") == REFUSED &&
       absent(preview, "published-incomplete") && bytes(staged, "payload", payload),
       "mismatched receipt refusal");
  close(staged);

  staged = stage(preview, "stage-mode");
  need(fchmod(staged, 0750) == 0 &&
       publish(root, preview, "stage-mode", staged, "published-mode") == REFUSED &&
       absent(preview, "published-mode"), "unsafe mode refusal");
  close(staged);

  staged = stage(preview, "stage-acl");
  nontrivial_acl(staged);
  need(publish(root, preview, "stage-acl", staged, "published-acl") == REFUSED &&
       absent(preview, "published-acl"), "nontrivial ACL refusal");
  close(staged);

  staged = stage(preview, "stage-swap");
  need(renameatx_np(preview, "stage-swap", preview, "held-original", RENAME_EXCL) == 0,
       "simulate observable staged name substitution");
  int replacement = new_dir(preview, "stage-swap");
  need(publish(root, preview, "stage-swap", staged, "published-swap") == REFUSED &&
       same_name(preview, "held-original", staged) && same_name(preview, "stage-swap", replacement) &&
       absent(preview, "published-swap") && bytes(staged, "payload", payload) &&
       bytes(staged, "receipt", receipt), "pre-commit substitution refusal");
  close(replacement); close(staged);

  pid_t child = fork();
  need(child >= 0, "fork inert before-commit interruption");
  if (child == 0) { close(stage(preview, "stage-interrupted")); _exit(71); }
  int status;
  need(waitpid(child, &status, 0) == child && WIFEXITED(status) &&
       WEXITSTATUS(status) == 71 && absent(preview, "published-interrupted"),
       "before-commit interruption left no published name");
  staged = held_dir(preview, "stage-interrupted");
  need(bytes(staged, "payload", payload) && bytes(staged, "receipt", receipt),
       "interrupted inert staging pair remained unpublished");
  close(staged);

  staged = stage(preview, "stage-sibling");
  need(renameatx_np(root, "preview", root, "preview-original", RENAME_EXCL) == 0,
       "simulate observable held sibling substitution");
  replacement = new_dir(root, "preview");
  need(publish(root, preview, "stage-sibling", staged, "published-sibling") == REFUSED &&
       same_name(root, "preview-original", preview) && same_name(root, "preview", replacement) &&
       absent(preview, "published-sibling") && absent(replacement, "published-sibling") &&
       bytes(staged, "receipt", receipt), "held sibling substitution refusal");
  need(unlinkat(root, "preview", AT_REMOVEDIR) == 0 &&
       renameatx_np(root, "preview-original", root, "preview", RENAME_EXCL) == 0 &&
       same_name(root, "preview", preview), "restore reviewed fixture name only");
  close(replacement); close(staged);

  staged = stage(preview, "stage-good");
  need(absent(preview, "published") &&
       publish(root, preview, "stage-good", staged, "published") == MOVED,
       "single no-replace directory publication");
  int final = held_dir(preview, "published");
  need(!distinct(final, staged) && bytes(final, "payload", payload) &&
       bytes(final, "receipt", receipt) && absent(preview, "stage-good"),
       "published payload and receipt in one unchanged held directory");
  need(same_name(root, "ordinary", ordinary) && same_name(ordinary, "sentinel", sent) &&
       bytes(ordinary, "sentinel", sentinel), "ordinary sentinel unchanged");
  puts("Darwin arm64: same-mount sibling pair published; substitution/mode/ACL/existing/incomplete/interruption refused; ordinary sentinel unchanged; no browser.");
  return 0;
}
