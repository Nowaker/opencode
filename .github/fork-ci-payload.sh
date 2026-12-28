#!/bin/bash
set -uo pipefail
bad=0
for i in 1 2 3 4 5 6; do
  rc=0
  (cd packages/tui && GITHUB_ACTIONS=false bun run test ./test/routes/session/tool-box.test.tsx) 2>&1 | tee "$OUT/tool-box-$i.log" | grep -E '^\(fail\)|^ *[0-9]+ (pass|fail)' || true
  rc=${PIPESTATUS[0]}
  printf 'run %s exit=%s\n' "$i" "$rc"
  if (( rc != 0 )); then bad=1; fi
done
exit $bad
