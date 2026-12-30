#!/bin/bash
# two-files.sh: the two files that ran into fast-ci's 150 s limit, alone and with 15 minutes each; per-test times tell slow from stuck.
export NO_COLOR=1 FORCE_COLOR=0 GITHUB_ACTIONS=false; bad=0; nproc
one(){ local s=$SECONDS; ( cd "$1" && timeout --kill-after=10s 900s bun run ../../script/test.ts --timeout 30000 "$2" ) > "$OUT/$(basename "$2").log" 2>&1; local c=$?; echo "== $2 exit=$c after $((SECONDS-s)) s"; [ $c = 0 ] || bad=1
  grep -aE '\[[0-9.]+(ms|s)\]' "$OUT/$(basename "$2").log" | tail -5 | cut -c1-200; grep -aE '^ *[0-9]+ (pass|fail|skip)$|\(fail\)' "$OUT/$(basename "$2").log" | head -12 | cut -c1-200; }
one packages/tui ./test/routes/home-layout.test.tsx
one packages/opencode ./test/session/pause.test.ts
exit $bad
