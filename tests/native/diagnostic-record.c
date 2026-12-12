#include <stdio.h>
#include <string.h>
#include "../../src/native/macos/diagnostic-record.h"

int main(void) {
  const struct { const char *wire; int valid; } cases[] = {
    {"1\topen\tlaunch-dispatched\t300000\n", 1},
    {"1\tupdate\tok\t0\n", 1},
    {"1\tinstall\tcommand-failed\t100\n", 1},
    {"1\tuninstall\tinterrupted\t300\n", 1},
    {"1\tupgrade\tok\t0\n", 1},
    {"2\topen\tlaunch-dispatched\t300000\n", 0},
    {"1\topen\tok\t0\n", 0},
    {"1\tupdate\tlaunch-dispatched\t0\n", 0},
    {"1\tinstall\tok\t0000\n", 0},
    {"1\tinstall\tok\t1\n", 0},
    {"1\tinstall\tok\t300100\n", 0},
    {"1\tinstall\tok\t+0\n", 0},
    {"1\tinstall\tok\t0\r\n", 0},
    {"1\tinstall\tok\t0\tprivate\n", 0},
    {"1\tinstall\tok\t0", 0},
    {"\n", 0}
  };
  for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
    if (chvm_valid_wire_record(cases[i].wire, strlen(cases[i].wire)) != cases[i].valid) return 1;
  }
  const char embedded[] = "1\tinstall\tok\t0\0\n";
  if (chvm_valid_wire_record(embedded, sizeof(embedded) - 1)) return 1;
  puts("Native protocol fixtures passed.");
  return 0;
}
