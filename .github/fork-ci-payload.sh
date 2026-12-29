set -e
cd packages/core
bun typecheck
for i in 1 2 3 4 5; do bun test test/database-write-hold.test.ts 2>&1 | grep " pass\| fail\|^(fail)"; done
