#!/usr/bin/env bash
# Linux CI wrapper for the checkout or exact-artifact packed proxy fixture.
set -euo pipefail
if [[ $# != 0 && $# != 3 ]]; then
  echo 'Usage: bash scripts/run-packed-proxy-isolated-linux.sh [<tarball> <version> <sha512 integrity>]' >&2
  exit 2
fi
test "$(uname -s)" = Linux
if [[ $# == 3 ]]; then
  # The release artifact still gates on the minimum supported runtime.
  test "$(node --version)" = v20.0.0
else
  case "$(node --version)" in
    v20.0.0|v26.14.0) ;;
    *) echo 'Expected Node.js 20.0.0 or 26.14.0 for the checkout proxy fixture.' >&2; exit 2 ;;
  esac
fi
test "$(id -u)" -ne 0
# Only the fixture process and its children are isolated, not runner setup.
sudo unshare --net -- /bin/bash -s -- "$(id -un)" "$HOME" "$(command -v node)" "$@" <<'BASH'
set -euo pipefail
runner_user=$1
runner_home=$2
node_bin=$3
shift 3
ip link set lo up
test "$(ip -o link show | cut -d: -f2 | xargs)" = lo
test -z "$(ip -4 route show default)"
test -z "$(ip -6 route show default)"
printf '%s\n' 'Verified isolated network namespace: loopback only, no IPv4 or IPv6 default route.'
exec runuser -u "$runner_user" -- env -i HOME="$runner_home" PATH="$(dirname "$node_bin"):/usr/local/bin:/usr/bin:/bin" LANG=C.UTF-8 \
  "$node_bin" scripts/check-packed-proxy.mjs "$@"
BASH
