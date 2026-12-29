#!/bin/bash
set -uo pipefail
cd packages/opencode; rc=0
for n in 1 2; do GITHUB_ACTIONS=false bun run test ./test/session/auto-switch-v1-matrix.test.ts 2>&1 | tee "$OUT/matrix-$n.log" | grep -E '^\(fail\)|^ *[0-9]+ (pass|fail)$' || true; done
grep -q '^(fail)' "$OUT"/matrix-*.log && rc=1
exit $rc
