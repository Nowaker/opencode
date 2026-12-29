#!/bin/bash
# The two files red only in background-calls-suite-3, three times on the base and on the tip.
set -uo pipefail
tip=$(git rev-parse HEAD); base=bb46d4af7dd050a4b986ed18f070e58961e0f12c; red=0
git config --global user.email bot@opencode.ai; git config --global user.name opencode
cp .github/fork-ci-payload.sh /tmp/p.sh 2>/dev/null
one() { local n=$1 k=$2 f=$3; (cd packages/opencode && bun run ../../script/test.ts --timeout 30000 --only-failures "./test/$f.test.ts") > "$OUT/$n-$k-${f//\//-}.log" 2>&1; rc=$?; echo "$n $k $f exit=$rc $(grep -E '^ *[0-9]+ (pass|fail)' "$OUT/$n-$k-${f//\//-}.log" | tr '\n' ' ') $(grep -E '^\(fail\)' "$OUT/$n-$k-${f//\//-}.log" | sort -u | head -3)"; }
for k in 1 2 3; do for n in base tip; do
  [ $n = base ] && ref=$base || ref=$tip
  git checkout -q --force "$ref" -- packages script || exit 3
  for f in cli/serve/prompt-origin snapshot/snapshot; do one $n $k $f; done
done; done
# Where the tip stops: the server's own log.
git checkout -q --force "$tip" -- packages script
