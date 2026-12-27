#!/bin/bash
set -uo pipefail
types=0
tests=0
bun run typecheck 2>&1 | tee "$OUT/typecheck.log" || types=$?
(cd packages/tui && GITHUB_ACTIONS=false bun run test ./test/routes/session/automatic-input-view.test.tsx) 2>&1 | tee "$OUT/test.log" || tests=$?
printf 'typecheck exit=%s; automatic-input-view.test.tsx exit=%s\n' "$types" "$tests"
(( types == 0 && tests == 0 ))
