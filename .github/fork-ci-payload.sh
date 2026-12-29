#!/bin/bash
# packages/sdk/openapi.json as script/generate.ts writes it.
set -euo pipefail
sed -n 1,20p script/generate.ts
(cd packages/opencode && bun dev generate > ../sdk/openapi.json)
bunx prettier --write packages/sdk/openapi.json > /dev/null 2>&1 || echo "no prettier"
git diff --stat -- packages/sdk; git diff --binary -- packages/sdk/openapi.json > "$OUT/openapi.patch"
