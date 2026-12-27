#!/bin/bash
set -uo pipefail
types=0
tests=0
bun run typecheck 2>&1 | tee "$OUT/typecheck.log" || types=$?
(cd packages/opencode && GITHUB_ACTIONS=false bun run ../../script/test.ts --timeout 30000 ./test/session/prompt.test.ts) 2>&1 | tee "$OUT/prompt.log" || tests=$?
printf 'typecheck exit=%s; prompt.test.ts exit=%s\n' "$types" "$tests"
(( types == 0 && tests == 0 ))
