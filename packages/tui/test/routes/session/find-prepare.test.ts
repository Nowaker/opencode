import { expect, test } from "bun:test"
import { SyntaxStyle } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { prepareFindBody } from "../../../src/routes/session/find-prepare"
import { setViewerTimeZone, viewerTimeZone } from "../../../src/util/viewer-time-zone"

test("prepares localized nested Markdown without mounting another transcript", async () => {
  const app = await createTestRenderer({ width: 40, height: 10, useThread: false })
  const syntax = SyntaxStyle.fromStyles({})
  const originalZone = viewerTimeZone()
  setViewerTimeZone("Etc/GMT+5")
  const time = "2020-02-03T12:34:00Z"
  const text = `- 🧩 **${time}** [link](https://example.test/shown) ![image](https://example.test/hidden)`
  const source = { kind: "speech", mode: "markdown", key: "part:body", ordinal: [2, 0], text, written: text, createdAt: Date.UTC(2020, 1, 3) } as const
  const options = {
    renderer: app.renderer,
    syntax,
    subtleSyntax: syntax,
    conceal: true,
    format: { date: "YYYY-MM-DD", time: "HH:mm" },
    budget: 1024,
  }
  try {
    const pending = prepareFindBody(source, options)
    expect(app.renderer.root.getChildren()).toEqual([])
    const prepared = await pending
    expect(prepared).toMatchObject({ key: "part:body", ordinal: [2, 0], coverage: "complete" })
    expect(prepared.leaves.map((leaf) => leaf.text.trim())).toEqual([
      "🧩 2020-02-03 07:34 link (https://example.test/shown) image",
    ])
    expect(app.renderer.root.getChildren()).toEqual([])
  } finally {
    setViewerTimeZone(originalZone)
    app.renderer.destroy()
    syntax.destroy()
  }
})
