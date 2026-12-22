#ifndef CHVM_MACOS_DIAGNOSTIC_RECORD_H
#define CHVM_MACOS_DIAGNOSTIC_RECORD_H
#include <stddef.h>
#include <string.h>

#define CHVM_MAX_WIRE_RECORD 64
#define CHVM_MAX_WIRE_RECORDS 16

/* On both sides only canonical ASCII decimal with whole 100 ms buckets.
 * The caller passes the byte length actually read, not strlen(input). */
static inline int chvm_valid_wire_record(const char *line, size_t length) {
  if (!line || length < 9 || length > CHVM_MAX_WIRE_RECORD ||
      line[0] != '1' || line[1] != '\t' || line[length - 1] != '\n') return 0;
  const char *command = line + 2;
  const char *end = line + length - 1;
  const char *sep1 = memchr(command, '\t', (size_t)(end - command));
  if (!sep1) return 0;
  const char *outcome = sep1 + 1;
  const char *sep2 = memchr(outcome, '\t', (size_t)(end - outcome));
  if (!sep2) return 0;
  const size_t cmd_len = (size_t)(sep1 - command);
  const size_t outcome_len = (size_t)(sep2 - outcome);
  const char *duration = sep2 + 1;
  const size_t n = (size_t)(end - duration);
#define CHVM_EQ(ptr, bytes, literal) ((bytes) == sizeof(literal) - 1 && memcmp((ptr), (literal), (bytes)) == 0)
  const int opening = CHVM_EQ(command, cmd_len, "open");
  if (!opening && !CHVM_EQ(command, cmd_len, "update") &&
      !CHVM_EQ(command, cmd_len, "install") && !CHVM_EQ(command, cmd_len, "uninstall") &&
      !CHVM_EQ(command, cmd_len, "upgrade")) return 0;
  if (!(opening ? CHVM_EQ(outcome, outcome_len, "launch-dispatched") : CHVM_EQ(outcome, outcome_len, "ok")) &&
      !CHVM_EQ(outcome, outcome_len, "command-failed") &&
      !CHVM_EQ(outcome, outcome_len, "interrupted")) return 0;
#undef CHVM_EQ
  if (n == 0 || n > 6 || (n > 1 && duration[0] == '0')) return 0;
  unsigned elapsed = 0;
  for (size_t i = 0; i < n; i++) {
    if (duration[i] < '0' || duration[i] > '9') return 0;
    elapsed = elapsed * 10u + (unsigned)(duration[i] - '0');
  }
  return elapsed <= 300000u && elapsed % 100u == 0;
}
#endif
