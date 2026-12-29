#!/bin/bash
# Red without the fix, green with it: the committed test, and three changed copies that say what the red depends on.
set -uo pipefail
red=0; src=packages/opencode/src/session/llm.ts; t=packages/opencode/test/session/prompt.test.ts; name='a turn stopped while two calls run'
one() { (cd packages/opencode && GITHUB_ACTIONS=false bun test --timeout 60000 ./test/session/prompt.test.ts -t "$name") > "$OUT/$1.log" 2>&1; }
cp $src "$OUT/llm.ts"; cp $t "$OUT/test.ts"; git show HEAD~3:$src > $src; git diff --quiet -- $src && { echo "the base already has the fix"; exit 2; }
for n in 1 2 3 4 5; do one without-$n; echo "without the fix, run $n: exit $?: $(grep -cE 'Controller is already closed' "$OUT/without-$n.log") uncaught"; done
sed -i 's/async execute(args, context) { return late.call(args.name, context) }/execute: (args, context) => late.call(args.name, context)/' $t; one plain-arrow; echo "copy with a plain arrow function: exit $?"; cp "$OUT/test.ts" $t
sed -i 's/tool", "late.ts"/tool", "stopped.ts"/; s/"late_call"/"stopped_call"/g' $t; one renamed; echo "copy with the tool called stopped_call: exit $?"; cp "$OUT/test.ts" $t
cp "$OUT/llm.ts" $src; git diff --quiet || { echo "not put back"; exit 2; }
for n in 1 2 3 4 5; do one with-$n; rc=$?; echo "with the fix, run $n: exit $rc"; [ $rc = 0 ] || red=1; done
(cd packages/opencode && bun run typecheck) > "$OUT/types.log" 2>&1; rc=$?; echo "types exit=$rc"; [ $rc = 0 ] || { red=1; grep 'error TS' "$OUT/types.log" | head; }
exit $red
