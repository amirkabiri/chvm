#include <unistd.h>

int main(void) {
  static const char marker[] = "chvm inert installed helper\n";
  return write(STDOUT_FILENO, marker, sizeof(marker) - 1) == (ssize_t)(sizeof(marker) - 1) ? 0 : 1;
}
