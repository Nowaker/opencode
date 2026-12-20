import { expect, test } from "bun:test"
import { RGBA, TextRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { createSignal } from "solid-js"
import { createFindCorpus } from "../../../src/routes/session/find-corpus"
import { bindFindLeaf } from "../../../src/routes/session/find-render"

test("paints the exact registered revision and removes the overlay on close without removing the leaf", async () => {
  const app = await createTestRenderer({ width: 32, height: 5, useThread: false })
  const leaf = { id: "leaf", messageID: "message", anchorID: "anchor", ordinal: 0 }
  const original = "😀 one two"
  const target = new TextRenderable(app.renderer, { content: original })
  app.renderer.root.add(target)
  const corpus = createFindCorpus({ order: () => order })
  const order = () => 0
  const palette = {
    active: { fg: RGBA.fromHex("#000000"), bg: RGBA.fromHex("#ffd83d") },
    passive: { fg: RGBA.fromHex("#ffffff"), bg: RGBA.fromHex("#314e96") },
  }
  const hits = [{ id: leaf.id, start: 3, end: 6 }, { id: leaf.id, start: 7, end: 10 }]
  const [current, setCurrent] = createSignal({ ...hits[0] })
  const [isOpen, setOpen] = createSignal(true)
  const dispose = bindFindLeaf(target, leaf, {
    isOpen,
    active: current,
    palette: () => palette,
    matchesFor: (id, text) => id === leaf.id && text === original ? hits : [],
    register: corpus.register,
  })
  const colored = (bg: RGBA) => app.captureSpans().lines[target.y].spans.find((span) => span.bg.equals(bg))?.text

  try {
    await app.renderOnce()
    const snapshot = corpus.snapshot()
    expect(corpus.lookup(leaf.id, original)?.target).toBe(target)
    expect(colored(palette.active.bg)).toBe("one")
    expect(colored(palette.passive.bg)).toBe("two")

    setCurrent({ ...hits[1] })
    await app.renderOnce()
    expect(colored(palette.active.bg)).toBe("two")
    expect(colored(palette.passive.bg)).toBe("one")
    expect(corpus.snapshot()).toBe(snapshot)

    target.content = "😀 red fox"
    await app.renderOnce()
    expect(corpus.lookup(leaf.id)?.text).toBe("😀 red fox")
    expect(colored(palette.active.bg)).toBeUndefined()
    expect(colored(palette.passive.bg)).toBeUndefined()

    target.content = original
    await app.renderOnce()
    setOpen(false)
    await app.renderOnce()
    expect(corpus.lookup(leaf.id)).toBeUndefined()
    expect(colored(palette.active.bg)).toBeUndefined()
    expect(colored(palette.passive.bg)).toBeUndefined()
    expect(app.captureCharFrame()).toContain("one two")
  } finally {
    dispose()
    app.renderer.destroy()
  }
})
