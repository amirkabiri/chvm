/* Research only: four ordinary operations against fixed literal fixtures. */
#define _DARWIN_C_SOURCE 1
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static int denied(void) { return errno == EACCES || errno == EPERM; }
static int closed_as_denied(int fd) {
  if (fd < 0) return denied();
  (void)close(fd);
  return 0;
}
int main(int argc, char **argv) {
  if (argc != 2 || getuid() == 0 || getuid() != geteuid()) return 2;
  int root = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  struct stat root_stat;
  if (root < 0 || fstat(root, &root_stat) != 0 || root_stat.st_uid == getuid()) return 3;
  int fd = openat(root, "positive", O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  char bytes[32] = {0};
  if (fd < 0 || read(fd, bytes, sizeof(bytes)) != 16 ||
      memcmp(bytes, "visible-fixture\n", 16) != 0 || close(fd) != 0) return 4;
  // Use known existing paths, exact denial errno, and an accessible control
  // in the same parent. This doesn't mistake a missing mount/file for denial.
  if (!closed_as_denied(openat(root, "store", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC))) return 5;
  if (!closed_as_denied(openat(root, "store/history", O_RDONLY | O_NOFOLLOW | O_CLOEXEC))) return 6;
  if (!closed_as_denied(openat(root, "store/history", O_WRONLY | O_NOFOLLOW | O_CLOEXEC))) return 7;
  if (!closed_as_denied(openat(root, "store/new", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600))) return 8;
  if (close(root) != 0) return 9;
  puts("second-user-denied");
  return 0;
}
