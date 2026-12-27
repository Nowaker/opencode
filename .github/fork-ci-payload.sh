#!/bin/bash
set -uo pipefail
types=0
tests=0
bun run typecheck 2>&1 | tee "$OUT/typecheck.log" || types=$?
for file in pause.test.ts parked-child-resubmission.test.ts; do
  rc=0
  (cd packages/opencode && GITHUB_ACTIONS=false bun run test "./test/session/$file") 2>&1 | tee "$OUT/$file.log" || rc=$?
  printf '%s exit=%s\n' "$file" "$rc"
  if (( rc != 0 )); then tests=1; fi
done
printf 'typecheck exit=%s; test failures=%s\n' "$types" "$tests"
(( types == 0 && tests == 0 ))
