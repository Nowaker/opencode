#!/bin/bash
# Type check and focused tests of OMO's background-call-ids (public fork), on a runner of the OpenCode fork.
set -uo pipefail
cd "$RUNNER_TEMP"; git clone -q --filter=blob:none --branch background-call-ids https://github.com/Nowaker/oh-my-openagent omo || exit 3
cd omo; [ "$(git rev-parse HEAD)" = 13d56cc53f80b7cbb6d6b63f85272cfc22a65b5d ] || { echo "another commit: $(git rev-parse HEAD)"; exit 3; }
git log --oneline -1; red=0
bun install --frozen-lockfile > "$OUT/omo-install.log" 2>&1 || { tail -30 "$OUT/omo-install.log"; exit 3; }
git checkout -q -- . # what the install generates
bun check --no-script --all -p packages/omo-opencode/tsconfig.json > "$OUT/omo-types.log" 2>&1; rc=$?; echo "types exit=$rc"; tail -5 "$OUT/omo-types.log"; [ $rc = 0 ] || red=1
bun test packages/omo-opencode/src/features/bash-background packages/omo-opencode/src/features/running-jobs packages/omo-opencode/src/tools/background-task packages/omo-opencode/src/plugin/tool-registry > "$OUT/omo-tests.log" 2>&1; rc=$?
echo "tests exit=$rc"; grep -E '^\(fail\)|^ *[0-9]+ (pass|fail|skip)' "$OUT/omo-tests.log" | tail -40; [ $rc = 0 ] || red=1
exit $red
