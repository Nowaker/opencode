#!/bin/bash
set -uo pipefail
types=0
tests=0
bun run typecheck 2>&1 | tee "$OUT/typecheck.log" || types=$?
for file in opencode/test/session/prompt.test.ts opencode/test/session/summary-request.test.ts opencode/test/session/background-notice.test.ts opencode/test/server/httpapi-session.test.ts core/test/util/vibeterm-head.test.ts tui/test/util/content-class.test.ts; do
  rc=0
  package=${file%%/*}
  (cd "packages/$package" && GITHUB_ACTIONS=false bun run test "./${file#*/}") 2>&1 | tee "$OUT/$package-${file##*/}.log" || rc=$?
  printf '%s exit=%s\n' "$file" "$rc"
  if (( rc != 0 )); then tests=1; fi
done
printf 'typecheck exit=%s; test failures=%s\n' "$types" "$tests"
(( types == 0 && tests == 0 ))
