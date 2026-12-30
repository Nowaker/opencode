#!/bin/bash
# startup-title.test.ts on the base and on the compaction tries, in turns on one machine.
main() {
  local base=fc4722821832da15406c9f62b6ef58712b16a9e0 mine=cb620c623eabbf5c0341503965e2008898ccc480
  nproc
  git config --global --add safe.directory "$PWD"
  for round in 1 2 3 4 5 6 7 8; do
    for sha in "$base" "$mine"; do
      git checkout -q --force --detach "$sha" || exit 2
      if (cd packages/opencode && bun run test test/cli/tui/startup-title.test.ts) > "$OUT/$round-${sha:0:10}.log" 2>&1; then r=pass; else r=FAIL; fi
      echo "round $round ${sha:0:10} $r"
    done
  done
  exit 0
}
main
