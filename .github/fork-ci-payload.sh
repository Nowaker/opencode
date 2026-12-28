#!/bin/bash
set -uo pipefail
bad=0
bun run typecheck 2>&1 | tail -n 40 | tee "$OUT/typecheck.log"; (( PIPESTATUS[0] == 0 )) || { bad=1; echo "typecheck RED"; }
for i in 1 2; do
  s=$SECONDS; rc=0
  (cd packages/opencode && GITHUB_ACTIONS=false timeout 600 bun test --timeout 30000 ./test/session/parked-child-resubmission.test.ts) > "$OUT/file-$i.log" 2>&1 || rc=$?
  echo "run $i exit=$rc seconds=$((SECONDS-s)) $(grep -E '^ *[0-9]+ (pass|fail)' "$OUT/file-$i.log" | tr '\n' ' ')"
  grep -E '^\(fail\)' "$OUT/file-$i.log" | head -n 10; [ $rc = 0 ] || { bad=1; tail -n 15 "$OUT/file-$i.log"; }
done
grep -oE '^\((pass|fail)\).*\[[0-9.]+ms\]' "$OUT/file-1.log" | sed -E 's/^(.*)\[([0-9.]+)ms\]/\2 \1/' | sort -rn | head -n 12
exit $bad
