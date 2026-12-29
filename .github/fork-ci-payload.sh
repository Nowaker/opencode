#!/bin/bash
# Both halves of the agent names in Oh My OpenAgent's task pop-up: generated SDK files, types and tests.
set -uo pipefail
red=0
count() { grep -E '^\(fail\)|^ *[0-9]+ (pass|fail|skip)' "$1" | tail -20; }
echo "== generated files"
bun packages/sdk/js/script/build.ts > "$OUT/sdk.log" 2>&1 || { red=1; tail -20 "$OUT/sdk.log"; }
git diff --stat -- packages/sdk; git diff --binary -- packages/sdk > "$OUT/sdk.patch"
echo "== types"
for p in schema opencode tui sdk/js; do rc=0; (cd packages/$p && bun run typecheck) > "$OUT/types-${p//\//-}.log" 2>&1 || rc=$?; echo "$p exit=$rc"; [ $rc = 0 ] || { red=1; tail -20 "$OUT/types-${p//\//-}.log"; }; done
echo "== tui"
(cd packages/tui && bun test --timeout 60000 ./test/util/agent-display.test.ts ./test/routes/session/agent-display-toast.test.tsx ./test/routes/session/agent-display-footer.test.tsx) > "$OUT/tui.log" 2>&1 || red=1; count "$OUT/tui.log"
echo "== server"
(cd packages/opencode && bun test --timeout 30000 ./test/server/httpapi-sdk.test.ts) > "$OUT/server.log" 2>&1 || red=1; count "$OUT/server.log"
echo "== without the fix: new tests must fail"
git checkout -q bb46d4af7dd050a4b986ed18f070e58961e0f12c -- packages/schema/src packages/tui/src/app.tsx
(cd packages/tui && bun test --timeout 60000 ./test/routes/session/agent-display-toast.test.tsx) > "$OUT/red-tui.log" 2>&1; count "$OUT/red-tui.log"
(cd packages/opencode && bun test --timeout 30000 ./test/server/httpapi-sdk.test.ts -t "plugin's toast") > "$OUT/red-server.log" 2>&1; count "$OUT/red-server.log"
echo "== Oh My OpenAgent"
cd "$RUNNER_TEMP"; git clone -q --filter=blob:none --branch toast-agent-parts https://github.com/Nowaker/oh-my-openagent omo || exit 3
cd omo; git log --oneline -1; [ "$(git rev-parse HEAD)" = 3546d9b5b1a6fbcff457c86dfb44106b3aa90f43 ] || exit 3
bun install --frozen-lockfile > "$OUT/omo-install.log" 2>&1 || { tail -30 "$OUT/omo-install.log"; exit 3; }
git checkout -q -- .
rc=0; bun check --no-script --all -p packages/omo-opencode/tsconfig.json > "$OUT/omo-types.log" 2>&1 || rc=$?; echo "types exit=$rc"; [ $rc = 0 ] || { red=1; tail -5 "$OUT/omo-types.log"; }
bun test packages/omo-opencode/src/features/task-toast-manager > "$OUT/omo-tests.log" 2>&1 || red=1; count "$OUT/omo-tests.log"
exit $red
