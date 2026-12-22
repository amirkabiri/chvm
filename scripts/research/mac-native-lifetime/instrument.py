"""Transform exact historical store code for an isolated qualification only."""
from pathlib import Path
import sys

source, output = map(Path, sys.argv[1:])
text = source.read_text()

def replace(before, after):
    global text
    assert text.count(before) == 1, "pinned source boundary changed"
    text = text.replace(before, after, 1)

replace("#include <unistd.h>\n", """#include <unistd.h>
#include <poll.h>

/* fd 0 is a finite request. Node keeps fd 3 open separately for the
 * lifetime of the parent. fd 4 is a supervisor-controlled lab barrier. */
enum { ORIGINAL, PLAIN, PRE, POST, BLOCKED };
static int fixture_phase;

static int parent_alive(void) {
  struct pollfd life = { .fd = 3, .events = POLLIN };
  return poll(&life, 1, 0) == 0;
}

static int gate(int native_block) {
  if (write(STDOUT_FILENO, "gate\\n", 5) != 5) return 0;
  char byte;
  if (native_block) {
    /* Deliberately block inside read(2), not a JS event-loop stall. The
     * independent supervisor keeps the other end open after parent death. */
    return read(4, &byte, 1) == 1 && byte == 'g';
  }
  struct pollfd waiting[2] = {
    { .fd = 3, .events = POLLIN },
    { .fd = 4, .events = POLLIN },
  };
  return poll(waiting, 2, -1) > 0 && waiting[0].revents == 0 &&
    waiting[1].revents == POLLIN && read(4, &byte, 1) == 1 && byte == 'g';
}
""")
replace("  if (!clear_stage(root, device)) return 0;",
        "  if ((fixture_phase != ORIGINAL && !parent_alive()) || !clear_stage(root, device)) return 0;")
replace("""  const int ok = owned && write(fd, record, len) == (ssize_t)len && fsync(fd) == 0 &&
      still_named(root, STAGE, &stage) && current_walk(w, root) &&""",
"""  const int ok = owned && write(fd, record, len) == (ssize_t)len && fsync(fd) == 0 &&
      (fixture_phase != PRE || gate(0)) &&
      (fixture_phase != BLOCKED || gate(1)) &&
      still_named(root, STAGE, &stage) && current_walk(w, root) &&""")
replace("      renameat(root, STAGE, root, name) == 0;",
"""      (fixture_phase == ORIGINAL || parent_alive()) &&
      renameat(root, STAGE, root, name) == 0;
  /* Once the rename commits, there is no cancellation rollback. */
  if (ok && fixture_phase == POST) (void)gate(0);""")
replace("  if (argc != 3 || getuid() == 0 || getuid() != geteuid() ||",
        "  if ((argc != 3 && argc != 4) || getuid() == 0 || getuid() != geteuid() ||")
replace("""  const int write_mode = strcmp(argv[1], "write-v1") == 0;
  if (!write_mode && strcmp(argv[1], "read-v1") != 0) return 2;
  (void)umask(077);
  alarm(1); /* Parent still imposes its own bounded wait. */""",
"""  if (argc == 4) {
    if (strcmp(argv[1], "write-lifetime-fixture") != 0) return 2;
    if (strcmp(argv[3], "plain") == 0) fixture_phase = PLAIN;
    else if (strcmp(argv[3], "pre") == 0) fixture_phase = PRE;
    else if (strcmp(argv[3], "post") == 0) fixture_phase = POST;
    else if (strcmp(argv[3], "blocked") == 0) fixture_phase = BLOCKED;
    else return 2;
  }
  const int write_mode = fixture_phase != ORIGINAL || strcmp(argv[1], "write-v1") == 0;
  if (!write_mode && strcmp(argv[1], "read-v1") != 0) return 2;
  (void)umask(077);
  /* More measurement headroom for the deliberately blocked lab phase.
   * The unchanged original executable still uses its one-second alarm. */
  alarm(fixture_phase == ORIGINAL ? 1 : 3);""")
output.write_text(text)
