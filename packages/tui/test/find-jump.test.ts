import { expect, test } from "bun:test"
import { ScrollBoxRenderable, TextRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { findMatchScrollTop, findViewportMatch } from "../src/routes/session/find-jump"

test("first Find step starts at the live viewport and jumps to the hit row inside its block", async () => {
  const app = await createTestRenderer({ width: 20, height: 6 })
  const scroll = new ScrollBoxRenderable(app.renderer, { height: 6 })
  const text = "first\n\n\n\n\nsecond third\n" + "tail\n".repeat(10)
  const target = new TextRenderable(app.renderer, { id: "block", content: text })
  app.renderer.root.add(scroll)
  scroll.add(target)
  const viewport = { scroll, lookup: () => ({ id: "leaf", anchorID: "block", messageID: "message", ordinal: 0, text, target }) }
  const hits = [
    { id: "leaf", start: 0, end: 5 },
    { id: "leaf", start: text.indexOf("second"), end: text.indexOf("second") + 6 },
    { id: "leaf", start: text.indexOf("third"), end: text.indexOf("third") + 5 },
  ]

  try {
    await app.renderOnce()
    scroll.scrollTo(3)
    await app.renderOnce()

    const hit = findViewportMatch({ hits, activeIndex: -1, direction: "next", limited: false }, viewport)
    expect(hit).toBe(hits[1])
    expect(hit && findMatchScrollTop(viewport, hit)).toBe(5)
    expect(findViewportMatch({ hits, activeIndex: -1, direction: "prev", limited: false }, viewport)).toBe(hits[0])
    expect(findViewportMatch({ hits, activeIndex: 1, direction: "next", limited: true }, viewport)).toBe(hits[2])
    expect(findViewportMatch({ hits, activeIndex: 2, direction: "next", limited: true }, viewport)).toBeUndefined()
    expect(findViewportMatch({ hits, activeIndex: 2, direction: "next", limited: false }, viewport)).toBe(hits[0])
  } finally {
    app.renderer.destroy()
  }
})
