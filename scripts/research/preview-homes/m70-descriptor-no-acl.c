/* Inert audit only: use the SDK ABI instead of reproducing struct stat in FFI. */
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <sys/acl.h>
#include <sys/stat.h>

int chvm_fixture_no_acl(int fd) {
  filesec_t sec = filesec_init();
  if (sec == NULL) return 0;
  struct stat attributes;
  acl_t acl = NULL;
  int allowed = 0;
  if (fstatx_np(fd, &attributes, sec) == 0) {
    errno = 0;
    int rc = filesec_get_property(sec, FILESEC_ACL, &acl);
    allowed = rc == -1 && errno == ENOENT;
  }
  if (acl != NULL) acl_free(acl);
  filesec_free(sec);
  return allowed;
}
