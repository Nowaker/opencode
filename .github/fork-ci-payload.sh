#!/bin/bash
# startup-prompt-sent: --prompt goes out once the prompt can take it. ses_d68025cadffe, Dec 30.
set -uo pipefail
bad=0
home=$(git rev-parse HEAD)
new="./test/routes/home-startup-prompt.test.tsx"
files="$new ./test/routes/session/provenance-actions.test.ts ./test/routes/home-layout.test.tsx ./test/component/prompt-seal.test.tsx ./test/component/prompt-startup-draft.test.ts ./test/component/prompt-archive.test.tsx ./test/component/prompt-admission-guard.test.tsx ./test/app-lifecycle.test.tsx ./test/prompt-control.test.ts"
run() { # label, history, files
  local rc=0
  (cd packages/tui && VIBETERM_BOUND_OFFSCREEN_HISTORY=$2 bun test --timeout 60000 $3) > "$OUT/$1.log" 2>&1 || rc=$?
  printf '%s exit=%s\n' "$1" "$rc"; grep -aE '^\((pass|fail)\).*--prompt|^\(fail\)|^error|^Expected|^Received|^ *[0-9]+ (pass|fail|skip)' "$OUT/$1.log" | cut -c1-220
  return $rc
}
for p in plugin tui opencode; do
  rc=0; (cd packages/$p && bun run typecheck) > "$OUT/$p-types.log" 2>&1 || rc=$?
  printf '%s typecheck exit=%s\n' "$p" "$rc"; grep -aE 'error TS' "$OUT/$p-types.log" | head -8; (( rc == 0 )) || bad=1
done
for history in 0 1; do run "history$history" $history "$files" || bad=1; done
rc=0; (cd packages/opencode && bun test --timeout 150000 ./test/cli/tui/startup-title.test.ts) > "$OUT/title.log" 2>&1 || rc=$?
printf 'startup-title exit=%s\n' "$rc"; (( rc == 0 )) || bad=1
echo "== without the change: the new tests must fail"
git checkout -q 9d54ab71f0 -- packages/tui/src
run red 0 "$new" && bad=1
git checkout -q "$home" -- packages
printf 'bad=%s\n' "$bad"
(( bad == 0 ))
