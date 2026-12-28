#!/bin/bash
set -uo pipefail
bad=0
bun run typecheck 2>&1 | tee "$OUT/typecheck.log" || bad=1
for i in 1 2 3; do
  rc=0
  (cd packages/opencode && GITHUB_ACTIONS=false bun run test ./test/session/parked-child-resubmission.test.ts) 2>&1 | tee "$OUT/resubmission-$i.log" || rc=$?
  printf 'run %s exit=%s\n' "$i" "$rc"
  if (( rc != 0 )); then bad=1; fi
done
exit $bad
