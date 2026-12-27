#!/bin/bash
set -eu
cd packages/opencode
export GITHUB_ACTIONS=false NO_COLOR=1 FORCE_COLOR=0
bad=0
for i in {1..12}; do
  started=$(date -u +%s)
  log="$OUT/attempt-$i.log"
  rc=0
  timeout --kill-after=10s 150s bun run ../../script/test.ts --timeout 30000 ./test/cli/serve/prompt-origin.test.ts > "$log" 2>&1 &
  run=$!
  while kill -0 "$run" 2>/dev/null; do
    ps -eo pid,ppid,stat,etime,args | awk '/(boot\.ts|index\.ts|opencode) serve / && !/awk/ {print}' >> "$OUT/attempt-$i.processes"
    sleep 2
  done
  wait "$run" || rc=$?
  elapsed=$(( $(date -u +%s) - started ))
  case "$rc" in
    0) printf '%s passed %ss\n' "$i" "$elapsed" ;;
    124|137) printf '%s timed out %ss (exit %s); last child output captured by the test runner:\n' "$i" "$elapsed" "$rc"; tail -30 "$log"; bad=1 ;;
    *) printf '%s failed %ss (exit %s)\n' "$i" "$elapsed" "$rc"; tail -30 "$log"; bad=1 ;;
  esac
  if (( rc != 0 )); then
    printf 'Observed serve processes (last samples; not proof of liveness after teardown):\n'
    tail -8 "$OUT/attempt-$i.processes"
  fi
done
exit "$bad"
