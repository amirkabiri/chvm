#include <CommonCrypto/CommonDigest.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <unistd.h>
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
_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "stat decoding endianness");
_Static_assert(offsetof(struct stat, st_mtimespec) == 48 && offsetof(struct stat, st_ctimespec) == 64,
               "stat timestamps ABI");
_Static_assert(offsetof(struct stat, st_size) == 96 && sizeof(((struct stat *)0)->st_size) == 8, "stat size ABI");
_Static_assert(offsetof(struct dirent, d_reclen) == 16 && sizeof(((struct dirent *)0)->d_reclen) == 2, "record length ABI");
_Static_assert(offsetof(struct dirent, d_namlen) == 18 && sizeof(((struct dirent *)0)->d_namlen) == 2, "name length ABI");
_Static_assert(offsetof(struct dirent, d_name) == 21 && sizeof(struct dirent) == 1048, "directory ABI");
_Static_assert(AT_SYMLINK_NOFOLLOW == 0x20 && (S_IFLNK | 0777) == 0xa1ff, "link stat ABI");
_Static_assert((O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK | O_SYMLINK) == 0x01200104, "held link ABI");
_Static_assert(sizeof(CC_SHA256_CTX) == 104 && CC_SHA256_DIGEST_LENGTH == 32, "digest ABI");
_Static_assert(sizeof(int) == 4, "errno ABI");
int main(void) { return 0; }
