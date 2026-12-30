#!/bin/bash
# record-every-send: beforeDispatch for shell commands and for what goes out again after an unarchive. ses_d68025cadffe, Dec 30.
set -uo pipefail
bad=0
home=$(git rev-parse HEAD)
new="./test/component/prompt-archive.test.tsx"
files="$new ./test/component/prompt-typing.test.tsx ./test/component/prompt-admission-guard.test.tsx ./test/component/prompt-execution-home.test.tsx ./test/prompt-control.test.ts"
run() { # label, history, files
  local rc=0
  (cd packages/tui && VIBETERM_BOUND_OFFSCREEN_HISTORY=$2 bun test --timeout 60000 $3) > "$OUT/$1.log" 2>&1 || rc=$?
  printf '%s exit=%s\n' "$1" "$rc"; grep -aE '^\(fail\)|^error|^ *[0-9]+ (pass|fail|skip)' "$OUT/$1.log"
  return $rc
}
for p in plugin tui opencode; do
  rc=0; (cd packages/$p && bun run typecheck) > "$OUT/$p-types.log" 2>&1 || rc=$?
  printf '%s typecheck exit=%s\n' "$p" "$rc"; grep -aE 'error TS' "$OUT/$p-types.log" | head -8; (( rc == 0 )) || bad=1
done
for history in 0 1; do run "history$history" $history "$files" || bad=1; done
echo "== without the change: the new tests must fail"
git checkout -q 42e0e03535571250ad23d29ccf8d273447bc5342 -- packages/tui/src
run red 0 "$new" && bad=1
git checkout -q "$home" -- packages
printf 'bad=%s\n' "$bad"
(( bad == 0 ))
