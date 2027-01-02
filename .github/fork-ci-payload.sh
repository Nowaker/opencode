#!/bin/bash
# Builds this commit's Linux binary for the real-engine tests of the background calls. Never installed anywhere.
set -euo pipefail
git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/anomalyco/opencode.git
git fetch -q upstream '+refs/heads/v1:refs/remotes/upstream/v1' --tags || true
export OPENCODE_ALLOW_MISSING_RETRY_CAP=1 OPENCODE_VERSION=${OPENCODE_VERSION:-1.19.6-vt-0-bgcalls}
rm -f .github/fork-ci-payload.sh.lock; bash .vibeterm/build.sh --build-only --target linux-x64 --output-dir "$RUNNER_TEMP/bgbuild" 2>&1 | tail -30
"$RUNNER_TEMP/bgbuild/opencode" --version
cp "$RUNNER_TEMP/bgbuild/opencode" "$OUT/opencode"; sha256sum "$OUT/opencode"
