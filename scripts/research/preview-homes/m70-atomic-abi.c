#include <fcntl.h>
#include <stddef.h>
#include <stdio.h>
#include <sys/stat.h>

_Static_assert(sizeof(struct stat) == 144, "unexpected Darwin stat ABI");
_Static_assert(offsetof(struct stat, st_dev) == 0 && sizeof(((struct stat *)0)->st_dev) == 4, "dev ABI");
_Static_assert(offsetof(struct stat, st_mode) == 4 && sizeof(((struct stat *)0)->st_mode) == 2, "mode ABI");
_Static_assert(offsetof(struct stat, st_nlink) == 6 && sizeof(((struct stat *)0)->st_nlink) == 2, "nlink ABI");
_Static_assert(offsetof(struct stat, st_ino) == 8 && sizeof(((struct stat *)0)->st_ino) == 8, "ino ABI");
_Static_assert(offsetof(struct stat, st_uid) == 16 && sizeof(((struct stat *)0)->st_uid) == 4, "uid ABI");
_Static_assert(FILESEC_ACL == 5, "filesec property ABI");
_Static_assert((S_IFDIR | 0700) == 0x41c0 && (S_IFREG | 0600) == 0x8180, "mode constants");
_Static_assert((O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW) == 0x01100100, "directory open flags");
_Static_assert((O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK) == 0x01000104, "marker open flags");
_Static_assert(RENAME_EXCL == 4, "rename flags");
int main(void) { return 0; }
