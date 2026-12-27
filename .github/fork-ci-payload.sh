#!/bin/bash
set -uo pipefail
types=0
tests=0
bun run typecheck 2>&1 | tee "$OUT/typecheck.log" || types=$?
(cd packages/tui && GITHUB_ACTIONS=false bun run test ./test/component/prompt-startup-draft.test.ts) 2>&1 | tee "$OUT/test.log" || tests=$?
printf 'typecheck exit=%s; prompt-startup-draft.test.ts exit=%s\n' "$types" "$tests"
(( types == 0 && tests == 0 ))
