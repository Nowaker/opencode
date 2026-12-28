#!/bin/bash
set -uo pipefail
cd packages/tui
cat > test/ui/probe.test.tsx <<'T'
/** @jsxImportSource @opentui/solid */
import { test } from "bun:test"
import { TextRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
test("probe", async () => {
  let label!: TextRenderable
  const app = await testRender(() => <box flexDirection="column"><text ref={(e: TextRenderable) => (label = e)} height={1} wrapMode="none" truncate>abcdefghijklmnopqrstuvwxyz0123456789</text><text>below</text></box>, { width: 20, height: 4 })
  await app.renderOnce()
  for (const [a, b] of [[0, 4], [0, 9], [2, 15], [9, 10], [12, 20], [0, 20]]) {
    app.renderer.startSelection(label, a, 0); app.renderer.updateSelection(label, b, 0); await app.renderOnce()
    const lit = app.captureSpans().lines[0].spans.map((s) => `${s.text}|${s.bg.r.toFixed(2)},${s.bg.a.toFixed(2)}`).join("  ")
    console.log("PROBE", a, b, JSON.stringify(label.getSelection()), JSON.stringify(label.getSelectedText()), JSON.stringify(app.renderer.getSelection()!.getSelectedText()), lit)
  }
  app.renderer.destroy()
})
T
clean() { sed 's/\x1b\[[0-9;]*m//g' | grep -vE '^ +at |TreeSitter client destroyed|^[█▀▄ ]*$|^  Session   |^  Continue |^$'; }
export GITHUB_ACTIONS=false
bun test test/ui/probe.test.tsx 2>&1 | clean
bun test test/routes/session/copy-modes.test.tsx test/routes/session/tool-box.test.tsx --timeout 60000 2>&1 | clean | cut -c1-1500
echo "BASE: the drag that begins on a plugin tool's line, before this work"
cp test/routes/session/copy-modes.test.tsx "$RUNNER_TEMP/keep.tsx"
git checkout -q e351c93275628adf6d043b5f333d8e1c9721dca4 -- src ../../patches && (cd ../.. && bun install --frozen-lockfile >/dev/null 2>&1)
bun test test/routes/session/copy-modes.test.tsx -t "a drag" --timeout 60000 2>&1 | clean | cut -c1-1500
exit 0
