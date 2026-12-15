#define _POSIX_C_SOURCE 200809L
#include <fcntl.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#define MAX_CHAIN 64
#define READ_DIR (O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)

struct id { dev_t dev; ino_t ino; };
struct chain { struct id ids[MAX_CHAIN]; size_t length; };

static bool equal(struct id a, struct id b) {
    return a.dev == b.dev && a.ino == b.ino;
}

static bool has(const struct chain *chain, struct id id) {
    for (size_t i = 0; i < chain->length; i++) {
        if (equal(chain->ids[i], id)) return true;
    }
    return false;
}

/* Only use held roots. No PATH lookup, traversal by user input, or browser calls. */
static bool prove(int leaf, struct id root, struct chain *result) {
    int fd = fcntl(leaf, F_DUPFD_CLOEXEC, 6);
    if (fd < 0) return false;
    bool ok = false;
    while (result->length < MAX_CHAIN) {
        struct stat st;
        if (fstat(fd, &st) != 0 || !S_ISDIR(st.st_mode) || st.st_ino == 0) break;
        struct id id = {st.st_dev, st.st_ino};
        if (has(result, id)) break;
        result->ids[result->length++] = id;
        if (equal(id, root)) {
            ok = result->length >= 2;
            break;
        }
        int next = openat(fd, "..", READ_DIR);
        if (next < 0) break;
        if (close(fd) != 0) {
            (void)close(next);
            return false;
        }
        fd = next;
    }
    return close(fd) == 0 && ok;
}

int main(int argc, char **argv) {
    (void)argv;
    if (argc != 1) return 2;
    struct stat st;
    if (fstat(3, &st) != 0 || !S_ISDIR(st.st_mode)) return 2;
    struct id root = {st.st_dev, st.st_ino};
    struct chain preview = {0}, ordinary = {0};
    if (!prove(4, root, &preview) || !prove(5, root, &ordinary)) return 2;
    return has(&ordinary, preview.ids[0]) || has(&preview, ordinary.ids[0]) ? 1 : 0;
}
