import { expect, test } from "bun:test"
import { TextRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { findMatchRow } from "../src/routes/session/find-position"

test("UTF-16 match offsets follow the rendered rows after a resize", async () => {
  const app = await createTestRenderer({ width: 8, height: 10 })
  const content = "a   bbbbb \tZ\n🙂界é xxxxx\n\nEND"
  const text = new TextRenderable(app.renderer, { content, wrapMode: "word" })
  app.renderer.root.add(text)
  const matches = ["   ", "bbbbb", "\t", "Z", "🙂", "界", "́", "xxxxx", "END"]
  const rows = () => matches.map((match) => findMatchRow(text, content.indexOf(match)))

  try {
    await app.renderOnce()
    expect(rows()).toEqual([0, 1, 1, 2, 3, 3, 3, 4, 6])
    expect(findMatchRow(text, content.indexOf("🙂") + 1)).toBe(3)
    expect(findMatchRow(text, content.indexOf("\n"))).toBeUndefined()
    expect(findMatchRow(text, content.length)).toBeUndefined()

    app.renderer.resize(13, 10)
    await app.renderOnce()
    expect(rows()).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 3])
  } finally {
    app.renderer.destroy()
  }
})
