#!/bin/bash
set -uo pipefail
tip=$(git rev-parse HEAD); base=bb46d4af7dd050a4b986ed18f070e58961e0f12c; red=0
git config --global user.email bot@opencode.ai; git config --global user.name opencode
(cd packages/core && bun run typecheck) 2>&1 | tail -3; [ ${PIPESTATUS[0]} = 0 ] || red=1
new() { (cd packages/core && bun test --timeout 30000 ./test/npm.test.ts) > "$OUT/npm-$1.log" 2>&1; rc=$?; echo "npm.test $1 exit=$rc $(grep -E '^ *[0-9]+ (pass|fail)|^\(fail\)' "$OUT/npm-$1.log" | tr '\n' ' ')"; }
origin() { (cd packages/opencode && bun run ../../script/test.ts --timeout 30000 --only-failures ./test/cli/serve/prompt-origin.test.ts) > "$OUT/origin-$1.log" 2>&1; rc=$?; echo "prompt-origin $1 exit=$rc $(grep -E '^ *[0-9]+ (pass|fail)' "$OUT/origin-$1.log" | tr '\n' ' ')"; }
git checkout -q "$base" -- packages/core/src/npm.ts; new without; for k in 1 2 3; do origin without-$k; done
git checkout -q "$tip" -- packages/core/src/npm.ts; for k in 1 2 3; do new with-$k; [ $rc = 0 ] || red=1; done; for k in 1 2 3 4 5; do origin with-$k; [ $rc = 0 ] || red=1; done
exit $red
