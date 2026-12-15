/* ABI facts only; no files, descriptors, ACLs, or paths are inspected. */
#if !defined(__APPLE__) || !defined(__aarch64__)
#error "Darwin arm64 only"
#endif
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <sys/stat.h>

int main(void) {
  _Static_assert(CHAR_BIT == 8, "unexpected byte width");
  _Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "unexpected byte order");
  _Static_assert(sizeof(int) == 4 && sizeof(mode_t) == 2, "unexpected scalar ABI");
  printf("{\"statSize\":%zu,\"acl\":%d,\"mode\":%d,\"privateDirectory\":%d,"
         "\"enoent\":%d,\"ebadf\":%d}\n", sizeof(struct stat),
         (int)FILESEC_ACL, (int)FILESEC_MODE, S_IFDIR | 0700, ENOENT, EBADF);
  return 0;
}
