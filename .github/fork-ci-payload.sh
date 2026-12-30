#!/bin/bash
# The stop during a package install with every signal: red without the fix, green with it.
set -uo pipefail
tip=$(git rev-parse HEAD); base=bb46d4af7dd050a4b986ed18f070e58961e0f12c; red=0
git config --global user.email bot@opencode.ai; git config --global user.name opencode
(cd packages/core && bun run typecheck) 2>&1 | tail -3; [ ${PIPESTATUS[0]} = 0 ] || red=1
new() { (cd packages/core && bun test --timeout 30000 ./test/npm.test.ts) > "$OUT/npm-$1.log" 2>&1; rc=$?; echo "npm.test $1 exit=$rc $(grep -E '^ *[0-9]+ (pass|fail)|^\(fail\)' "$OUT/npm-$1.log" | tr '\n' ' ')"; }
git checkout -q 26977b48971 -- packages/core/src/npm-signals.ts; new without-this-fix; git checkout -q "$tip" -- packages/core/src/npm-signals.ts
git checkout -q "$base" -- packages/core/src/npm.ts; new without
git checkout -q "$tip" -- packages/core/src/npm.ts; for k in 1 2 3; do new with-$k; [ $rc = 0 ] || red=1; done
exit $red
