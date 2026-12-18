import { expect, test } from "bun:test"
import path from "node:path"

// Every release handler in the TUI that runs an action must first ask isClick (ui/click.ts), directly, through
// onTime in question.tsx, or by delegating to an onClick-built handler. Otherwise a drag's release, a cancelled
// gesture or another button can run it. Copy-on-select and drag cleanup are not actions and are listed by value.
const notActions = new Set([
  "release",
  "!Flag.OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT ? copySelection : undefined",
])

function handlers(source: string) {
  const found: string[] = []
  for (const match of source.matchAll(/onMouseUp=\{/g)) {
    let depth = 1
    let end = match.index + match[0].length
    while (depth > 0 && end < source.length) {
      if (source[end] === "{") depth++
      if (source[end] === "}") depth--
      end++
    }
    found.push(source.slice(match.index + match[0].length, end - 1).trim())
  }
  return found
}

test("every onMouseUp action in the TUI is gated by isClick", async () => {
  const root = path.join(import.meta.dir, "../../src")
  const unguarded: string[] = []
  for await (const file of new Bun.Glob("**/*.tsx").scan(root)) {
    for (const handler of handlers(await Bun.file(path.join(root, file)).text())) {
      const guarded =
        handler.includes("isClick(") ||
        handler.includes("onTime(") ||
        /^[\w.]+\.onMouseUp$/.test(handler) ||
        /\b\w+\.onMouseUp\(/.test(handler) ||
        notActions.has(handler)
      if (!guarded) unguarded.push(`${file}: ${handler.split("\n")[0]}`)
    }
  }
  expect(unguarded).toEqual([])
})
