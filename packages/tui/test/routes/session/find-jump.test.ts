import { expect, test } from "bun:test"
import { BoxRenderable, ScrollBoxRenderable, type TextBufferRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { findViewportMatch } from "../../../src/routes/session/find-jump"

test("without a wrap, the first step goes to the nearest of several matches off the screen", async () => {
  const app = await createTestRenderer({ width: 20, height: 4, useThread: false })
  const scroll = new ScrollBoxRenderable(app.renderer, { id: "scroll", height: 4 })
  app.renderer.root.add(scroll)
  for (const id of ["a", "b", "c", "d"]) scroll.add(new BoxRenderable(app.renderer, { id, height: 4, flexShrink: 0 }))
  const lookup = (id: string) => ({ id, text: "", messageID: id, anchorID: id, ordinal: 0, target: undefined as TextBufferRenderable | undefined })
  const hit = (id: string) => ({ id, start: 0, end: 1 })
  const first = (ids: string[], direction: "next" | "prev", limited: boolean) =>
    findViewportMatch({ hits: ids.map(hit), activeIndex: -1, direction, limited }, { scroll, lookup })?.id
  try {
    await app.renderOnce()
    scroll.scrollTo(12)
    await app.renderOnce()
    expect(first(["a", "b"], "next", true)).toBe("b")
    expect(first(["a", "b"], "next", false)).toBe("a")
    scroll.scrollTo(0)
    await app.renderOnce()
    expect(first(["c", "d"], "prev", true)).toBe("c")
    expect(first(["c", "d"], "prev", false)).toBe("d")
  } finally {
    app.renderer.destroy()
  }
})
