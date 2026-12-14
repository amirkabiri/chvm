#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_ACTIONS" == true && "$GITHUB_REPOSITORY" == amirkabiri/chvm && "$GITHUB_HEAD_REF" == test/readme-live-terminal-138 ]]
[[ -t 0 && -t 1 && -t 2 ]]
if [[ "${1:-}" == --probe ]]; then
  # Actual MinTTY PTY stream, rendered using two distinctive terminal colors.
  printf '\033[38;2;57;255;146m%s\033[0m\n' 'CHVM LIVE PTY MARKER CHVM LIVE PTY MARKER CHVM LIVE PTY MARKER'
  printf '\033[38;2;255;72;155m%s\033[0m\n' 'CHVM LIVE PTY COLOR CONTROL CHVM LIVE PTY COLOR CONTROL'
  /usr/bin/sleep 15
  exit 0
fi
[[ $# -eq 0 ]]
root="$(/usr/bin/cygpath -u "$CHVM_DEMO_STAGE")"
export MSYS2_ARG_CONV_EXCL='*'
function chvm() {
  if [[ "$1" == open ]]; then
    command node --require "$CHVM_DEMO_STAGE/contained-observer.cjs" "$CHVM_DEMO_CLI" "$@"
  else
    command node "$CHVM_DEMO_CLI" "$@"
  fi
}
function record() {
  local stage="$1"; shift
  printf '\033[38;2;57;255;146m$ chvm %s\033[0m\n' "$*"
  : > "$root/shot-$stage"
  /usr/bin/sleep 1.1
  chvm "$@"
}
record ls ls
/usr/bin/sleep 1.7
: > "$root/done-ls"
# The published CLI is invoked exactly as displayed. Quiet mode avoids
# rendering the native runner temp path; the next actual listing proves install.
printf '\033[38;2;57;255;146m$ chvm install 138 --quiet\033[0m\n'
: > "$root/shot-install"
/usr/bin/sleep 1.6
: > "$root/done-install"
chvm install 138 --quiet
record installed ls
/usr/bin/sleep 1.7
: > "$root/done-installed"
: > "$root/install.ready"
for ((i=0;i<1200;i++)); do
  [[ ! -f "$root/open.ready" ]] || break
  /usr/bin/sleep .1
done
[[ -f "$root/open.ready" ]]
record open open 138
: > "$root/open.done"
/usr/bin/sleep 2.5
: > "$root/done-open"
