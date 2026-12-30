#!/bin/bash
# stop-marks.sh: one test of pause.test.ts again and again: free, on one core, on one core that is busy; then the whole file three times. Tells "signal too early" from "a Stop gets lost".
export NO_COLOR=1 FORCE_COLOR=0 GITHUB_ACTIONS=false; cd packages/opencode || exit 2; bad=0; nproc
t="marks of a run nobody sent"
run(){ local n=$1; shift; local s=$SECONDS; timeout --kill-after=10s 120s "$@" bun test --timeout 30000 -t "$t" ./test/session/pause.test.ts > "$OUT/$n.log" 2>&1; local c=$?; echo "$n exit=$c $((SECONDS-s)) s $(grep -aE '^ *[0-9]+ (pass|fail)$' "$OUT/$n.log" | tr -s ' \n' ' ') $(grep -aE '^error:' "$OUT/$n.log" | head -1 | cut -c1-160)"; [ $c = 0 ] || bad=1; }
for i in 1 2 3 4 5 6 7 8; do run free-$i env; done
for i in 1 2 3 4 5 6 7 8; do run onecore-$i taskset -c 0; done
( taskset -c 0 sh -c 'while :; do :; done' ) & b1=$!; ( taskset -c 0 sh -c 'while :; do :; done' ) & b2=$!
for i in 1 2 3 4 5 6 7 8; do run busycore-$i taskset -c 0; done
pkill -P $b1; pkill -P $b2; kill $b1 $b2 2>/dev/null
for i in 1 2 3; do s=$SECONDS; timeout --kill-after=10s 600s bun test --timeout 30000 --only-failures ./test/session/pause.test.ts > "$OUT/whole-$i.log" 2>&1; c=$?; echo "whole-$i exit=$c $((SECONDS-s)) s $(grep -aE '^ *[0-9]+ (pass|fail)$' "$OUT/whole-$i.log" | tr -s ' \n' ' ')"; grep -aE '^\(fail\)|^error:' "$OUT/whole-$i.log" | head -6 | cut -c1-200; [ $c = 0 ] || bad=1; done
exit $bad
