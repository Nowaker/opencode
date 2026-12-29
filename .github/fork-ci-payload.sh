#!/bin/bash
set -uo pipefail
types=0
tests=0
bun run typecheck 2>&1 | tee "$OUT/typecheck.log" || types=$?
run() {
  local package=$1 file=$2 rc=0
  (cd "packages/$package" && GITHUB_ACTIONS=false bun run test "./$file") 2>&1 | tee "$OUT/$package-${file##*/}.log" || rc=$?
  results+=("$package/$file exit=$rc $(grep -E '^ *[0-9]+ (pass|fail|skip)$' "$OUT/$package-${file##*/}.log" | tr -s ' \n' ' ')")
  (( rc == 0 )) || tests=1
}
results=()
run core test/util/vibeterm-head.test.ts
for f in background-notice prompt summary-request; do run opencode test/session/$f.test.ts; done
for f in $(cd packages/opencode && ls test/session/auto-switch*.test.ts 2>/dev/null); do run opencode "$f"; done
for f in test/util/content-class.test.ts test/routes/session/background-ends.test.ts test/routes/session/tool-box.test.tsx test/routes/session/adopt-latest-selection.test.tsx; do run tui "$f"; done
printf '%s\n' "${results[@]}"
printf 'typecheck exit=%s; test failures=%s\n' "$types" "$tests"
(( types == 0 && tests == 0 ))
