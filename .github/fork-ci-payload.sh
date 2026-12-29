#!/bin/bash
set -uo pipefail
bad=0
home=$(git rev-parse HEAD)
files="./test/component/prompt-popup-submit.test.ts ./test/component/prompt-startup-draft.test.ts ./test/component/prompt-slash-typed-out.test.tsx ./test/instant/startup-draft.test.ts ./test/prompt-control.test.ts ./test/routes/session/adopt-latest-selection.test.tsx"
run() { # label, history, files
  local rc=0
  (cd packages/tui && VIBETERM_BOUND_OFFSCREEN_HISTORY=$2 bun test --timeout 60000 $3) > "$OUT/$1.log" 2>&1 || rc=$?
  printf '%s exit=%s\n' "$1" "$rc"; grep -E '^\(fail\)|^ *[0-9]+ (pass|fail|skip)' "$OUT/$1.log"
  return $rc
}
at() { git checkout -q "$1" -- packages; }
for tip in popup:bf4d7e65de874071d2223f8ef316d90762b3f3e3 draft:6df75dc59f591291faf30c89d9f3fd3aedf380de gone:99b6e428ba9a5855b765a2be8c9e4f58e6fc1c88; do
  name=${tip%%:*}; at "${tip#*:}"
  rc=0; (cd packages/tui && bun run typecheck) > "$OUT/$name-types.log" 2>&1 || rc=$?
  printf '%s typecheck exit=%s\n' "$name" "$rc"; (( rc == 0 )) || bad=1
  for history in 0 1; do run "$name-history$history" $history "$files" || bad=1; done
done
echo "== without the fixes: new tests must fail"
git checkout -q bb46d4af7dd050a4b986ed18f070e58961e0f12c -- packages/tui/src
run red 0 "$files"
git checkout -q "$home" -- packages
printf 'bad=%s\n' "$bad"
(( bad == 0 ))
