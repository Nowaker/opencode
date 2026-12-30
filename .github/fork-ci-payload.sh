#!/bin/bash
# The two session test files that need longer than the suite's 480 s once the background calls are merged, in full.
set -uo pipefail
red=0
(cd packages/opencode && bun run typecheck) > "$OUT/types-opencode.log" 2>&1; rc=$?; echo "types opencode exit=$rc"; [ $rc = 0 ] || { red=1; grep -E 'error TS' "$OUT/types-opencode.log" | head -40; }
for f in parked-child-resubmission prompt; do
  s=$(date +%s); (cd packages/opencode && GITHUB_ACTIONS=false timeout 1200 bun test --timeout 60000 "./test/session/$f.test.ts") > "$OUT/test-$f.log" 2>&1; rc=$?
  echo "test $f exit=$rc in $(( $(date +%s)-s )) s: $(grep -E '^ *[0-9]+ (pass|skip|fail)|^Ran ' "$OUT/test-$f.log" | tr '\n' ' ')"; [ $rc = 0 ] || { red=1; grep -E '^\(fail\)' "$OUT/test-$f.log" | sort -u | head -40; }
done
exit $red
