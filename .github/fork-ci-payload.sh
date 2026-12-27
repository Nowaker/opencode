#!/usr/bin/env bash
# generate-sdk.sh: generates the SDK of a commit and writes the difference to $OUT/sdk-<commit>.patch. Belongs to dafb114d17
# (feat/wind-down-word) and a8c38ce174 (feat/unqueue-paused-prompt), one run each.
# Usage: OUT=DIR generate-sdk.sh [CHECKOUT]. CHECKOUT (default: the current directory) is clean and has its dependencies installed.
set -euo pipefail
: "${OUT:?set OUT to the folder for the patch}"; mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
cd "$(cd "${1:-.}" && git rev-parse --show-toplevel)"
[ -z "$(git status --porcelain)" ] || { echo "NOT RUN: the checkout has changes"; git status --short; exit 9; }
commit=$(git rev-parse --short=10 HEAD); scratch=$(mktemp -d); trap 'rm -rf "$scratch"' EXIT
for v in $(compgen -e | grep -E '^(VIBETERM|OPENCODE)_' || true); do unset "$v"; done
export XDG_DATA_HOME=$scratch/data XDG_CONFIG_HOME=$scratch/config XDG_CACHE_HOME=$scratch/cache XDG_STATE_HOME=$scratch/state
export OPENCODE_TOOLS_DATA_DIR=$scratch/tools OPENCODE_PLUGINS_DATA_DIR=$scratch/plugins OPENCODE_DISABLE_PROJECT_CONFIG=1
(cd packages/opencode && bun dev generate > "$scratch/openapi.json" < /dev/null)
[ -s "$scratch/openapi.json" ] || { echo "FAILED: no description of the API came out"; exit 1; }
mv "$scratch/openapi.json" packages/sdk/openapi.json
(cd packages/sdk/js && bun script/build.ts < /dev/null)
git status --short | tee "$OUT/sdk-$commit.files"
files=(packages/sdk/openapi.json packages/sdk/js/src/v2/gen/sdk.gen.ts packages/sdk/js/src/v2/gen/types.gen.ts)
other=$(git status --porcelain | cut -c4- | grep -vxF "$(printf '%s\n' "${files[@]}")" || true)
[ -z "$other" ] || { echo "NOTE: other files changed too, and are not in the patch:"; echo "$other"; }
git diff --binary -- "${files[@]}" > "$OUT/sdk-$commit.patch"
[ -s "$OUT/sdk-$commit.patch" ] || { echo "FAILED: the SDK did not change, though this commit changes routes"; exit 1; }
git diff --stat -- "${files[@]}"; echo "DONE: sdk-$commit.patch"
