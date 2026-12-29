#!/bin/bash
# Proves the test red without the fix and green with it, then type checks and runs the neighbours.
set -uo pipefail
red=0; src=packages/opencode/src/session/llm.ts; name='a turn stopped while two calls run'
one() { (cd packages/opencode && GITHUB_ACTIONS=false bun test --timeout 60000 ./test/session/prompt.test.ts -t "$name") > "$OUT/$1.log" 2>&1; }
fixed=$(git show HEAD:$src | git hash-object --stdin); cp $src "$OUT/llm.ts"
git show HEAD~3:$src > $src
[ "$(git hash-object $src)" != "$fixed" ] || { echo "the base already has the fix"; exit 2; }
for n in 1 2 3; do one without-$n; echo "without the fix, run $n: exit $? (expected: not 0)"; grep -E '^ *[0-9]+ (pass|fail)|already closed|\(fail\)|^ *[0-9]+ (pass|fail)' "$OUT/without-$n.log" | sort -u | head -5; done
cp "$OUT/llm.ts" $src; git diff --quiet || { echo "the source was not put back"; exit 2; }
for n in 1 2 3; do one with-$n; rc=$?; echo "with the fix, run $n: exit $rc"; [ $rc = 0 ] || red=1; done
(cd packages/opencode && bun run typecheck) > "$OUT/types.log" 2>&1; rc=$?; echo "types exit=$rc"; [ $rc = 0 ] || { red=1; grep 'error TS' "$OUT/types.log" | head; }
for f in session/llm session/llm-request session/processor-effect session/prompt; do [ -e packages/opencode/test/$f.test.ts ] || continue
  (cd packages/opencode && GITHUB_ACTIONS=false bun test --timeout 60000 "./test/$f.test.ts") > "$OUT/${f//\//-}.log" 2>&1; rc=$?; echo "$f exit=$rc: $(grep -E '^ *[0-9]+ (pass|fail)' "$OUT/${f//\//-}.log" | tr '\n' ' ')"; [ $rc = 0 ] || { red=1; grep -E '^\(fail\)' "$OUT/${f//\//-}.log" | sort -u | head -20; }; done
exit $red
