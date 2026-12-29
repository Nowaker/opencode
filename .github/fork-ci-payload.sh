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
for tip in popup:d344bcbae0c94308ce5ec15a150911012491acf8 line:042f80e99e1bbe9026d461c20aeaa55de33b837a merged:db8a025b7a674d04c1eae8d28cb77b7d5445d285; do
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
