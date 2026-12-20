import { expect, test } from "bun:test"
import { MarkdownRenderable, RGBA, SyntaxStyle } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { createRoot, createSignal } from "solid-js"
import { createFindCorpus } from "../../../src/routes/session/find-corpus"
import type { FindRenderable } from "../../../src/routes/session/find-jump"
import { bindFindRich } from "../../../src/routes/session/find-rich-render"

test("marks native table cells while Find is open and restores the same cells on close", async () => {
  const app = await createTestRenderer({ width: 56, height: 14, useThread: false })
  const syntax = SyntaxStyle.fromStyles({})
  const markdown = new MarkdownRenderable(app.renderer, {
    id: "native-message",
    content: "| First | Second |\n| ----- | ------ |\n| **needle** | *needle* |",
    syntaxStyle: syntax,
    internalBlockMode: "top-level",
    tableOptions: { style: "grid" },
    width: "100%",
  })
  app.renderer.root.add(markdown)
  const corpus = createFindCorpus<FindRenderable>({ order: () => (left, right) => left.ordinal - right.ordinal })
  const palette = {
    active: { fg: RGBA.fromHex("#000000"), bg: RGBA.fromHex("#ffd83d") },
    passive: { fg: RGBA.fromHex("#ffffff"), bg: RGBA.fromHex("#314e96") },
  }
  const picked = { id: "0:cell:1:1", start: 0, end: 6 }
  const state = createRoot((dispose) => {
    const [isOpen, setOpen] = createSignal(true)
    bindFindRich(markdown, (id, ordinal) => ({ id, ordinal, messageID: "message", anchorID: markdown.id }), {
      isOpen,
      palette: () => palette,
      active: () => picked,
      matchesFor: (id, text) => text === "needle" ? [{ id, start: 0, end: 6 }] : [],
      register: corpus.register,
    })
    return { dispose, setOpen }
  })
  const colored = (background: RGBA) => app.captureSpans().lines.flatMap((line) => line.spans)
    .filter((span) => span.bg.equals(background)).map((span) => span.text)

  try {
    await app.renderOnce()
    await app.renderOnce()
    expect(corpus.snapshot().records.filter((record) => record.text === "needle").map((record) => record.id)).toEqual([
      "0:cell:1:0", "0:cell:1:1",
    ])
    expect(colored(palette.passive.bg)).toEqual(["needle"])
    expect(colored(palette.active.bg)).toEqual(["needle"])

    state.setOpen(false)
    await app.renderOnce()

    expect(colored(palette.passive.bg)).toEqual([])
    expect(colored(palette.active.bg)).toEqual([])
    expect(app.captureCharFrame()).toContain("needle")
  } finally {
    state.dispose()
    app.renderer.destroy()
    syntax.destroy()
  }
})
