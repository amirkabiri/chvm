#!/usr/bin/env bash
# Keep dependency setup outside; run only the Jest suite in this namespace.
set -euo pipefail
test "$(uname -s)" = Linux
test "$(id -u)" -ne 0
test "$#" = 0
test "$CHVM_INSTALL_EXPECT_HOST" = linux/x64
fixture_home=$(mktemp -d "$RUNNER_TEMP/chvm-jest-home.XXXXXX")
trap 'rm -rf -- "$fixture_home"' EXIT

sudo --non-interactive unshare --net -- /bin/bash -s -- \
  "$(id -un)" "$fixture_home" "$(command -v node)" "$(command -v pnpm)" \
  "$CHVM_INSTALL_EXPECT_HOST" <<'BASH'
set -euo pipefail
runner_user=$1
fixture_home=$2
node_bin=$3
pnpm_bin=$4
expected_host=$5

ip link set lo up
test "$(ip -o link show | cut -d: -f2 | xargs)" = lo
test -z "$(ip -4 route show default)"
test -z "$(ip -6 route show default)"
runner=(runuser -u "$runner_user" -- env -i HOME="$fixture_home" \
  PATH="$(dirname "$node_bin"):$(dirname "$pnpm_bin"):/usr/local/bin:/usr/bin:/bin" \
  LANG=C.UTF-8 CI=true CHVM_INSTALL_EXPECT_HOST="$expected_host")

# TEST-NET-1 is not a service. This must fail before any connection can be made.
"${runner[@]}" "$node_bin" <<'NODE'
if (process.getuid() === 0) throw new Error('Jest must not run as root.');
const { createConnection } = require('node:net');
const socket = createConnection({ host: '192.0.2.1', port: 9 });
socket.setTimeout(1000, () => {
  socket.destroy();
  console.error('Timed out rather than proving egress unreachable.');
  process.exitCode = 1;
});
socket.once('connect', () => {
  socket.destroy();
  console.error('Unexpected non-loopback connection.');
  process.exitCode = 1;
});
socket.once('error', error => {
  if (error.code !== 'ENETUNREACH') {
    console.error('Unexpected egress probe result:', error.code);
    process.exitCode = 1;
    return;
  }
  console.log('Verified Jest network namespace: only loopback, no IP default routes, egress unreachable.');
});
NODE
exec "${runner[@]}" "$pnpm_bin" test --runInBand
BASH
