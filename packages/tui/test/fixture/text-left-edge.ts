// Run on its own by ui/text-left-edge.test.ts: OpenTUI's native fault here never returns, so only a kill ends it.
import { createTestRenderer } from "@opentui/core/testing"
import { BoxRenderable, TextareaRenderable, TextRenderable } from "@opentui/core"

const text = "~/work/project:master 世界 👩‍💻 end"
const wide = await createTestRenderer({ width: 160, height: 12, useThread: false })
const narrow = await createTestRenderer({ width: 40, height: 40, useThread: false })
const drawn: string[] = []
// Rows above the text that anything was drawn on: from column -1 a glyph lands at the end of the row before.
let stray = 0

async function draw(setup: typeof wide, item: TextRenderable | TextareaRenderable | BoxRenderable, top: number) {
  setup.renderer.root.add(item)
  await setup.renderOnce()
  const rows = setup.captureCharFrame().split("\n")
  if (top > 0 && rows[top - 1]!.trim()) stray++
  setup.renderer.root.remove(item)
  item.destroyRecursively()
  return rows[top]!.trimEnd()
}

for (let width = 1; width <= 40; width++)
  for (const wrapMode of ["word", "char", "none"] as const)
    for (const left of [-1, -2, -7, 1 - width])
      for (const top of [0, 1]) {
        const place = { position: "absolute", left, top, width, wrapMode } as const
        await draw(narrow, new TextRenderable(narrow.renderer, { ...place, content: text }), top)
        await draw(narrow, new TextareaRenderable(narrow.renderer, { ...place, height: 5, initialValue: text }), top)
      }
for (const top of [0, 1]) {
  const place = { position: "absolute", left: -2, top, width: 60 } as const
  const clip = new BoxRenderable(wide.renderer, { ...place, height: 2, overflow: "hidden" })
  clip.add(new TextRenderable(wide.renderer, { content: text }))
  drawn.push(await draw(wide, new TextRenderable(wide.renderer, { ...place, content: text }), top))
  drawn.push(await draw(wide, new TextareaRenderable(wide.renderer, { ...place, height: 2, initialValue: text }), top))
  drawn.push(await draw(wide, clip, top))
}
console.log(JSON.stringify({ stray, drawn }))
process.exit(0)
