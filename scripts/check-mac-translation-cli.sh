#!/usr/bin/env bash
# Inert shape check: no Rosetta installation, Chromium download or launch.
set -euo pipefail
candidate="${1:-}"
if [[ -n "$candidate" ]]; then [[ "$candidate" = /* ]] && test -f "$candidate"; fi
test "$(uname -m)" = arm64
test "$(id -u)" -ne 0
if ! /usr/sbin/pkgutil --pkg-info com.apple.pkg.RosettaUpdateAuto >/dev/null 2>&1; then
  printf '%s\n' '{"rosettaReceiptFound":false,"cliComparisonCompleted":false}'
  exit 0
fi
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/chvm-translation-cli.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
cd "$work"
download() {
  curl --fail --silent --show-error --max-time 90 --max-filesize "$3" --proto '=https' --output "$2" "$1"
}

# Official Node 22.23.5 release checksums, checked before extracting only node.
download https://nodejs.org/dist/v22.23.5/node-v22.23.5-darwin-arm64.tar.gz arm.tgz 56000000
download https://nodejs.org/dist/v22.23.5/node-v22.23.5-darwin-x64.tar.gz intel.tgz 56000000
printf '%s\n' \
  'e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d  arm.tgz' \
  'c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422  intel.tgz' | shasum -a 256 -c -
arm=node-v22.23.5-darwin-arm64/bin/node
intel=node-v22.23.5-darwin-x64/bin/node
tar -xzf arm.tgz "$arm"
tar -xzf intel.tgz "$intel"
test "$(/usr/bin/lipo -archs "$arm")" = arm64
test "$(/usr/bin/lipo -archs "$intel")" = x86_64
test "$(env -i "$work/$arm" -p 'process.arch+":"+process.version')" = arm64:v22.23.5
test "$(env -i "$work/$intel" -p 'process.arch+":"+process.version')" = x64:v22.23.5

download https://registry.npmjs.org/chvm/-/chvm-1.10.9.tgz chvm.tgz 2000000
hash="$(/usr/bin/openssl dgst -sha512 -binary chvm.tgz | /usr/bin/openssl base64 -A)"
test "$hash" = 'WalszX2qaqPcRwVy1yFYscLfpw7jnPsIyygwLH0GGsG2o2UTjq2qTXtHDAsyfmgWJaQnShDRFglTMt4qdvZRWw=='
tar -xzf chvm.tgz package/dist/cli.cjs

cat > fetch-fixture.cjs <<'JS'
const fs = require('node:fs');
globalThis.fetch = async input => {
  const url = String(input);
  fs.appendFileSync(process.env.FIXTURE_REQUESTS, url + '\n');
  if (url !== process.env.FIXTURE_MANIFEST) throw new Error('Unexpected request in offline fixture');
  const version = process.env.FIXTURE_VERSION ?? '138.0.7204.185';
  const chromium_main_branch_position = Number(process.env.FIXTURE_REVISION ?? 1465706);
  return Response.json([{ version, channel: 'Stable', chromium_main_branch_position }]);
};
JS

base=https://raw.githubusercontent.com/amirkabiri/chvm/refs/heads/main/public/manifest
check() {
  local node="$1" manifest="$2" label="$3" result
  local expected="$base/$manifest.json"
  mkdir "$label home"
  local -a fixture
  fixture=(
    "CHVM_HOME=$work/$label home" "FIXTURE_REQUESTS=$work/$label.requests"
    "FIXTURE_MANIFEST=$expected" NO_PROXY='*' "NODE_OPTIONS=--require=\"$work/fetch-fixture.cjs\""
  )
  test "$(env -i "$work/$node" package/dist/cli.cjs --version)" = 1.10.9
  env -i "${fixture[@]}" "$work/$node" package/dist/cli.cjs update --force >"$label.out" 2>"$label.err"
  printf '%s\n' "$expected" | cmp - "$label.requests"
  if [[ "$label" == intel ]]; then
    result=0
    env -i "${fixture[@]}" "$work/$node" package/dist/cli.cjs install 1465706 --quiet >"$label.install.out" 2>"$label.install.err" || result=$?
    test "$result" = 1
    grep -Fx 'Error: Unsupported platform: darwin x64' "$label.install.err"
    printf '%s\n' "$expected" | cmp - "$label.requests"
  fi
  printf 'chvm 1.10.9 got %s.json under %s Node from the offline fixture\n' "$manifest" "$label"
}
check "$arm" mac_arm native
check "$intel" mac intel

# Detect whether switching Node architectures in one home leaves the other
# catalog cached. Rows are synthetic and distinct; there is no browser access.
active_cli=package/dist/cli.cjs
shared="$work/shared home"
mkdir "$shared"
shared_cli() {
  local node="$1" manifest="$2" version="$3" revision="$4"
  shift 4
  env -i "CHVM_HOME=$shared" "FIXTURE_REQUESTS=$shared/requests" \
    "FIXTURE_MANIFEST=$base/$manifest.json" "FIXTURE_VERSION=$version" \
    "FIXTURE_REVISION=$revision" NO_PROXY='*' \
    "NODE_OPTIONS=--require=\"$work/fetch-fixture.cjs\"" \
    "$work/$node" "$active_cli" "$@"
}
shared_revision() {
  local node="${1:-$arm}" target=mac_arm
  if [[ "$node" == "$intel" ]]; then target=mac; fi
  shared_cli "$node" "$target" 138.0.7204.185 1465706 ls --json |
    env -i "$work/$arm" -e 'const s=require("node:fs").readFileSync(0,"utf8");const d=JSON.parse(s);if(d.available.length!==1 || Object.keys(d.installed).length!==0)process.exit(1);console.log(d.available[0].chromium_main_branch_position)'
}
shared_cli "$arm" mac_arm 138.0.7204.185 1465706 update --force
test "$(shared_revision)" = 1465706
shared_cli "$intel" mac 93.0.4500.0 123456 update --force
shared_cli "$arm" mac_arm 138.0.7204.185 1465706 update > shared-warm.out
grep -F 'Using cached list' shared-warm.out
test "$(shared_revision)" = 123456
printf '%s\n' "$base/mac_arm.json" "$base/mac.json" | cmp - "$shared/requests"
shared_cli "$arm" mac_arm 138.0.7204.185 1465706 update --force
test "$(shared_revision)" = 1465706
shared_cli "$arm" mac_arm 138.0.7204.185 1465706 update > shared-repaired-warm.out
grep -F 'Using cached list' shared-repaired-warm.out
printf '%s\n' "$base/mac_arm.json" "$base/mac.json" "$base/mac_arm.json" | cmp - "$shared/requests"
printf '%s\n' '{"chvmVersion":"1.10.9","sharedCacheReusedAcrossArchitectures":true,"nativeForceRefreshRepairedCache":true,"browserExecuted":false}'

if [[ -n "$candidate" ]]; then
  active_cli="$candidate"
  shared="$work/candidate shared home"
  mkdir "$shared"
  shared_cli "$arm" mac_arm 138.0.7204.185 1465706 update
  shared_cli "$intel" mac 93.0.4500.0 123456 update
  test "$(shared_revision "$arm")" = 1465706
  test "$(shared_revision "$intel")" = 123456
  shared_cli "$arm" mac_arm 138.0.7204.185 1465706 update > candidate-native-warm.out
  shared_cli "$intel" mac 93.0.4500.0 123456 update > candidate-translated-warm.out
  grep -F 'Using cached list' candidate-native-warm.out
  grep -F 'Using cached list' candidate-translated-warm.out
  printf '%s\n' "$base/mac_arm.json" "$base/mac.json" | cmp - "$shared/requests"
  test ! -e "$shared/available.json"
  printf '%s\n' '{"candidateSharedCacheIsolated":true,"bothWarmRequestsSkipped":true,"browserExecuted":false}'
fi
