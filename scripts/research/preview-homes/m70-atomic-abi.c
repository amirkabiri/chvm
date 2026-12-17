#include <CommonCrypto/CommonDigest.h>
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
_Static_assert(AT_SYMLINK_NOFOLLOW == 0x20 && (S_IFLNK | 0777) == 0xa1ff, "link stat ABI");
_Static_assert((O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK | O_SYMLINK) == 0x01200104, "held link ABI");
_Static_assert(sizeof(CC_SHA256_CTX) == 104 && CC_SHA256_DIGEST_LENGTH == 32, "digest ABI");
#include <sys/attr.h>
#include <sys/vnode.h>
_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "bulk byte order");
_Static_assert(ATTR_BIT_MAP_COUNT == 5 && sizeof(struct attrlist) == 24 &&
               offsetof(struct attrlist, bitmapcount) == 0 &&
               offsetof(struct attrlist, commonattr) == 4 &&
               offsetof(struct attrlist, volattr) == 8 &&
               offsetof(struct attrlist, dirattr) == 12 &&
               offsetof(struct attrlist, fileattr) == 16 &&
               offsetof(struct attrlist, forkattr) == 20, "bulk request ABI");
_Static_assert(sizeof(attribute_set_t) == 20 &&
               offsetof(attribute_set_t, commonattr) == 0, "bulk returned mask ABI");
_Static_assert(sizeof(attrreference_t) == 8 &&
               offsetof(attrreference_t, attr_dataoffset) == 0 &&
               offsetof(attrreference_t, attr_length) == 4, "bulk reference ABI");
_Static_assert(ATTR_CMN_RETURNED_ATTRS == 0x80000000 && ATTR_CMN_ERROR == 0x20000000 &&
               ATTR_CMN_NAME == 1 && ATTR_CMN_OBJTYPE == 8, "bulk mask ABI");
_Static_assert(VREG == 1 && VDIR == 2 && VLNK == 5 && sizeof(fsobj_type_t) == 4, "bulk type ABI");
int main(void) { return 0; }
