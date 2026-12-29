#!/bin/bash
# Generates the SDK of this commit, then type checks and runs the focused tests of the background calls with it.
set -uo pipefail
root=$PWD; scratch=$(mktemp -d); red=0
gen() (
  set -e
  export XDG_DATA_HOME=$scratch/data XDG_CONFIG_HOME=$scratch/config XDG_CACHE_HOME=$scratch/cache XDG_STATE_HOME=$scratch/state OPENCODE_DISABLE_PROJECT_CONFIG=1
  cd "$root/packages/opencode"; bun dev generate > "$scratch/openapi.json" < /dev/null; [ -s "$scratch/openapi.json" ]
  mv "$scratch/openapi.json" "$root/packages/sdk/openapi.json"
  cd "$root/packages/sdk/js"; bun script/build.ts < /dev/null
)
gen > "$OUT/sdk.log" 2>&1 || { echo "SDK FAILED"; tail -40 "$OUT/sdk.log"; exit 1; }
git status --short
git diff --binary -- packages/sdk > "$OUT/bg-sdk.patch"; git diff --stat -- packages/sdk; [ ! -s "$OUT/bg-sdk.patch" ] || { echo 'SDK has to be committed'; }
for p in schema core plugin opencode tui; do
  (cd packages/$p && bun run typecheck) > "$OUT/types-$p.log" 2>&1; rc=$?; echo "types $p exit=$rc"; [ $rc = 0 ] || { red=1; grep -E 'error TS' "$OUT/types-$p.log" | head -60; }
done
t() { local dir=$1 name=$2; shift 2; (cd packages/$dir && GITHUB_ACTIONS=false bun test --timeout 60000 "$@") > "$OUT/test-$name.log" 2>&1; rc=$?; echo "test $name exit=$rc: $(grep -E '^ *[0-9]+ (pass|fail)' "$OUT/test-$name.log" | tr '\n' ' ')"; [ $rc = 0 ] || { red=1; grep -E '^\(fail\)' "$OUT/test-$name.log" | head -40; }; }
for f in session/revert-compact session/session session/prompt-compaction; do [ ! -e packages/opencode/test/$f.test.ts ] || t opencode "${f//\//-}" "./test/$f.test.ts"; done
t opencode prompt-undo ./test/session/prompt.test.ts -t 'a message that starts no turn while an undo is open|undo|revert'
for f in $(cd packages/tui/test && git ls-files | grep -iE 'revert|message-actions|undo' | grep -E '\.test\.tsx?$'); do t tui "$(basename "$f")" "./test/$f"; done
exit $red
