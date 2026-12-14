/* Inert packaging-only fixture. It cannot read or write diagnostics. */
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
  if (argc != 2 || strcmp(argv[1], "packaging-proof") != 0) return 2;
  return puts("chvm native packaging fixture") < 0 ? 3 : 0;
}
