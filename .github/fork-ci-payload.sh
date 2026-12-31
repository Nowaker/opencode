cd packages/opencode; code=0
run() { echo "== $1"; bun test --timeout 60000 "$1" > one.log 2>&1 || code=1; grep -E '^\(fail|^error|^ *[0-9]+ (pass|fail)|^Ran' one.log | sort -u | cut -c1-230; cp one.log "$OUT/$(basename "$1")-$2.log"; rm one.log; }
for f in retry message-v2 compaction compaction-stop compaction-completion summary-request processor-effect processor-meridian auto-switch-v1-matrix live-events; do [ -e test/session/$f.test.ts ] && run test/session/$f.test.ts 1; done
for i in 1 2 3 4 5 6 7 8 9 10; do run test/session/live-events-processor.test.ts $i; done
echo "ALLDONE $code"; exit $code
