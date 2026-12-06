// Inert probe: reports this process only. No file writes, networking, or browser.
#include <errno.h>
#include <stdio.h>
#include <sys/sysctl.h>

int main(void) {
#if defined(__arm64__) || defined(__aarch64__)
  const char *arch = "arm64";
  const int expected = 0;
#elif defined(__x86_64__)
  const char *arch = "x86_64";
  const int expected = 1;
#else
#error Unsupported probe architecture
#endif
  int translated = 0;
  size_t length = sizeof(translated);
  if (sysctlbyname("sysctl.proc_translated", &translated, &length, NULL, 0) != 0) {
    if (errno != ENOENT) {
      fprintf(stderr, "Could not read this process's Rosetta translation state.\n");
      return 2;
    }
    translated = 0;
  } else if (length != sizeof(translated) || (translated != 0 && translated != 1)) {
    fprintf(stderr, "Unexpected translation state.\n");
    return 2;
  }
  printf("{\"compiledArchitecture\":\"%s\",\"translated\":%s,\"browserExecuted\":false}\n",
         arch, translated ? "true" : "false");
  return translated == expected ? 0 : 1;
}
