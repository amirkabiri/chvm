#!/usr/bin/env bash
# Shared full macOS offline CLI gate for pull requests and sealed releases.
set -euo pipefail
test "$(uname -s):$(uname -m)" = Darwin:arm64
pnpm install --frozen-lockfile
node --test scripts/release/release-classification.test.mjs
node --test scripts/npm-preview/beta-source-evidence.test.mjs
node --test scripts/research/preview-homes/preview-home-siblings.test.mjs
node --test scripts/release/mac-diagnostics-artifact.test.mjs
pnpm exec tsc --noEmit --noUnusedLocals --noUnusedParameters
pnpm exec tsc -p tsconfig.boundaries.json
pnpm exec tsc -p tsconfig.test.json --noEmit
pnpm build
CHVM_CHECK_PACKED_UPDATE_CONTRACT=1 npm run test:pack
node --import tsx --test tests/eap-menu.test.mts tests/apple-silicon-trial-pin.test.mts tests/apple-silicon-host-catalog.test.mts tests/experimental-mac-fetch.test.mts tests/experimental-mac-launch.test.mts tests/experimental-mac-stage-path.test.mts tests/experimental-mac-packaged-cli.test.mjs
CHVM_INSTALL_EXPECT_HOST=darwin/arm64 pnpm test --runInBand
