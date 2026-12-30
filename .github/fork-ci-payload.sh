#!/bin/bash
# stop-before.sh: the two new cases of pause.test.ts, three times; prints which pass and which fail.
export NO_COLOR=1 FORCE_COLOR=0 GITHUB_ACTIONS=false; cd packages/opencode || exit 2; bad=0
for i in 1 2 3; do timeout --kill-after=10s 180s bun test --timeout 30000 -t "Stop just before the run|marks of a run nobody sent" ./test/session/pause.test.ts > "$OUT/$i.log" 2>&1; c=$?; echo "try $i exit=$c $(grep -aE '^ *[0-9]+ (pass|fail)$' "$OUT/$i.log" | tr -s ' \n' ' ')"; grep -aE '^\((pass|fail)\)|^error:' "$OUT/$i.log" | cut -c1-220; [ $c = 0 ] || bad=1; done; exit $bad
