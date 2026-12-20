import { expect, test } from "bun:test"
import { SyntaxStyle } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { createEffect, createRoot, createSignal } from "solid-js"
import { indexLoadedFindBodies, type FindMessageBody } from "../../../src/routes/session/find-body-index"
import { createFindCorpus } from "../../../src/routes/session/find-corpus"

function prompt(id: string, text: string): FindMessageBody {
  return {
    info: {
      id,
      sessionID: "session",
      role: "user",
      time: { created: 100 },
      agent: "build",
      model: { providerID: "test", modelID: "test" },
    },
    parts: [{ id: `part-${id}`, sessionID: "session", messageID: id, type: "text", text }],
  }
}

test("a changed body never keeps stale offsets or drops unrelated prepared chat", async () => {
  const app = await createTestRenderer({ width: 40, height: 10, useThread: false })
  const syntax = SyntaxStyle.fromStyles({})
  const first = prompt("first", "unchanged")
  const test = createRoot((dispose) => {
    const [messages, setMessages] = createSignal([first, prompt("second", "before")])
    const [open, setOpen] = createSignal(true)
    const corpus = createFindCorpus({ order: () => (left, right) => left.messageID.localeCompare(right.messageID) })
    const [coverage, setCoverage] = createSignal<string>()
    const preparation = { renderer: app.renderer, syntax, subtleSyntax: syntax, conceal: true }
    indexLoadedFindBodies({
      open,
      messages,
      localizeUser: () => false,
      preparation: () => preparation,
      register: corpus.registerProjected,
      projectionCoverage: setCoverage,
    })
    const ready = Promise.withResolvers<void>()
    createEffect(() => {
      if (coverage() === "complete") ready.resolve()
    })
    return { dispose, ready: ready.promise, setMessages, setOpen, corpus }
  })
  try {
    await test.ready
    const initial = test.corpus.snapshot().records
    expect(initial.map((record) => record.text)).toEqual(["unchanged", "before"])

    test.setMessages([first, prompt("second", "after")])

    expect(test.corpus.snapshot().records.map((record) => record.text)).toEqual(["unchanged"])
    expect(test.corpus.snapshot().records[0]?.id).toBe(initial[0]?.id)
    test.setOpen(false)
    expect(test.corpus.snapshot().records).toEqual([])
  } finally {
    test.dispose()
    app.renderer.destroy()
    syntax.destroy()
  }
}, 2_000)
