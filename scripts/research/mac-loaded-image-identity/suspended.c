/* Inert native-only experiment. Never opens a chvm home or receives a row. */
#define _DARWIN_C_SOURCE 1
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static OSStatus verify_loaded_code(pid_t pid, const char *cdhash) {
  const int number = (int)pid;
  CFStringRef expression = CFStringCreateWithFormat(NULL, NULL, CFSTR("cdhash H\"%s\""), cdhash);
  CFNumberRef key_pid = CFNumberCreate(NULL, kCFNumberIntType, &number);
  const void *keys[] = { kSecGuestAttributePid }, *values[] = { key_pid };
  CFDictionaryRef attributes = key_pid ? CFDictionaryCreate(NULL, keys, values, 1,
      &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks) : NULL;
  SecCodeRef guest = NULL;
  SecRequirementRef requirement = NULL;
  OSStatus result = errSecParam;
  if (expression && attributes) {
    result = SecRequirementCreateWithString(expression, kSecCSDefaultFlags, &requirement);
    if (result == errSecSuccess) result = SecCodeCopyGuestWithAttributes(NULL, attributes, kSecCSDefaultFlags, &guest);
    if (result == errSecSuccess) result = SecCodeCheckValidity(guest, kSecCSDefaultFlags, requirement);
  }
  if (guest) CFRelease(guest);
  if (requirement) CFRelease(requirement);
  if (attributes) CFRelease(attributes);
  if (key_pid) CFRelease(key_pid);
  if (expression) CFRelease(expression);
  return result;
}

static int reap(pid_t child, int *status) {
  const struct timespec slice = { .tv_nsec = 10000000 };
  for (unsigned i = 0; i < 200; i++) {
    const pid_t result = waitpid(child, status, WNOHANG);
    if (result == child) return 1;
    if (result < 0 && errno != EINTR) return 0;
    nanosleep(&slice, NULL);
  }
  return 0;
}

int main(int argc, char **argv) {
  if (argc != 4 || argv[1][0] != '/' ||
      strlen(argv[2]) != 40 || strspn(argv[2], "0123456789abcdef") != 40) return 2;
  const int expected = strcmp(argv[3], "admit") == 0;
  if (!expected && strcmp(argv[3], "refuse") != 0) return 2;
  int capture[2];
  if (pipe(capture) != 0) return 2;
  posix_spawn_file_actions_t actions;
  posix_spawnattr_t attr;
  if (posix_spawn_file_actions_init(&actions) != 0 || posix_spawnattr_init(&attr) != 0) return 2;
  if (posix_spawn_file_actions_addclose(&actions, capture[0]) != 0 ||
      posix_spawn_file_actions_adddup2(&actions, capture[1], STDOUT_FILENO) != 0 ||
      posix_spawn_file_actions_addclose(&actions, capture[1]) != 0 ||
      posix_spawnattr_setflags(&attr, POSIX_SPAWN_START_SUSPENDED) != 0) return 2;
  pid_t child = -1;
  char *const child_args[] = {argv[1], NULL};
  char *const child_env[] = {NULL};
  int started = posix_spawn(&child, argv[1], &actions, &attr, child_args, child_env);
  posix_spawn_file_actions_destroy(&actions);
  posix_spawnattr_destroy(&attr);
  close(capture[1]);
  if (started || child <= 1) { close(capture[0]); return 2; }
  /* posix_spawn started a child we own; keep it unreaped during dynamic
   * validation so the PID cannot designate a reused process. */
  struct pollfd marker = { .fd = capture[0], .events = POLLIN };
  int status = 0, done = 0, ok = 0;
  const int quiet = poll(&marker, 1, 150);
  const OSStatus trust = quiet == 0 ? verify_loaded_code(child, argv[2]) : errSecParam;
  if (quiet == 0 && expected && trust == errSecSuccess && kill(child, SIGCONT) == 0) {
    done = reap(child, &status);
    static const char allowed[] = "exact fixture ran\n";
    char data[64];
    if (done && WIFEXITED(status) && WEXITSTATUS(status) == 0) {
      ssize_t length = read(capture[0], data, sizeof(data));
      ok = length == (ssize_t)(sizeof(allowed) - 1) && memcmp(data, allowed, sizeof(allowed) - 1) == 0;
    }
  }
  if (!done) {
    kill(child, SIGKILL);
    done = reap(child, &status);
    if (done && quiet == 0 && !expected && trust == errSecCSReqFailed &&
        WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL) {
      char data[64];
      ok = read(capture[0], data, sizeof(data)) == 0;
    }
  }
  close(capture[0]);
  printf("expected=%s quietBeforeDecision=%s dynamicStatus=%d collected=%s controlPassed=%s\n",
         argv[3], quiet == 0 ? "yes" : "no", (int)trust, done ? "yes" : "no", ok ? "yes" : "no");
  return ok ? 0 : 1;
}
