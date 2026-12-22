import { expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { createFindCorpus, findLeafID, messageIDLeaf } from "../../../src/routes/session/find-corpus"

const position = { messageID: "message", anchorID: "part", ordinal: 0 }
const id = findLeafID({ ...position, partID: "part", kind: "markdown", blockKey: 0 })
const order = () => compareOrdinal
function compareOrdinal(a: { ordinal: number }, b: { ordinal: number }) {
  return a.ordinal - b.ordinal
}

test("snapshots follow changing transcript order rather than registration or IDs", () => {
  const [messages, setMessages] = createSignal(["z", "a"])
  const corpus = createFindCorpus({
    order: () => {
      const current = messages()
      return (a, b) => current.indexOf(a.messageID) - current.indexOf(b.messageID) || compareOrdinal(a, b)
    },
  })
  corpus.register({ ...position, id: "a", messageID: "a", text: "A" })
  corpus.register({ ...position, id: "z-1", messageID: "z", ordinal: 1, text: "Z1" })
  corpus.register({ ...position, id: "z-0", messageID: "z", text: "Z0" })

  expect(corpus.snapshot().records.map((record) => record.id)).toEqual(["z-0", "z-1", "a"])
  setMessages(["a", "z"])

  expect(corpus.snapshot().records.map((record) => record.id)).toEqual(["a", "z-0", "z-1"])
})

test("streamed replacement keeps the stable ID and rejects a lookup for older text", () => {
  const corpus = createFindCorpus({ order })
  corpus.register({ ...position, id, text: "e\u0301" })
  const prior = corpus.snapshot()
  expect(corpus.snapshot()).toBe(prior)

  corpus.register({ ...position, id, text: "e\u0301🦊" })

  expect(prior.records).toEqual([{ id, text: "e\u0301" }])
  expect(corpus.snapshot().records).toEqual([{ id, text: "e\u0301🦊" }])
  expect(corpus.lookup(id, "e\u0301")).toBeUndefined()
  expect(corpus.lookup(id, "e\u0301🦊")?.anchorID).toBe("part")
})

test("revealing and refolding a projected match preserves one search record and survives stale cleanup", () => {
  const corpus = createFindCorpus<{ name: string }>({ order })
  const leaf = { ...position, id, text: "same" }
  const oldProjection = corpus.registerProjected({ ...leaf, text: "old" })
  const projection = corpus.registerProjected(leaf)
  const folded = corpus.snapshot()
  expect(folded.records).toEqual([{ id, text: "same" }])
  expect(corpus.lookup(id, "same")).toEqual(leaf)

  const prior = corpus.register({ ...leaf, target: { name: "old" } })
  const target = { name: "new" }
  const current = corpus.register({ ...leaf, target })

  oldProjection()
  prior()

  expect(corpus.lookup(id, "same")?.target).toBe(target)
  expect(corpus.snapshot()).toBe(folded)
  current()
  expect(corpus.lookup(id, "same")).toEqual(leaf)
  expect(corpus.snapshot()).toBe(folded)
  projection()
  expect(corpus.snapshot().records).toEqual([])
})

test("updated mounted text wins the snapshot while old offsets can only resolve to an exact projection", () => {
  const corpus = createFindCorpus<{ name: string }>({ order })
  const leaf = { ...position, id, text: "before" }
  const removeProjection = corpus.registerProjected(leaf)
  const target = { name: "mounted" }
  corpus.register({ ...leaf, text: "after", target })

  expect(corpus.snapshot().records).toEqual([{ id, text: "after" }])
  expect(corpus.lookup(id, "after")?.target).toBe(target)
  expect(corpus.lookup(id, "before")).toEqual(leaf)
  removeProjection()
  expect(corpus.lookup(id, "before")).toBeUndefined()
  expect(corpus.lookup(id)?.target).toBe(target)
})

test("the leaf cap keeps the newest records in transcript order and reports omitted history", () => {
  const corpus = createFindCorpus({ order })
  const ids = Array.from({ length: 2_049 }, (_, blockKey) =>
    findLeafID({ ...position, partID: "part", kind: "markdown", blockKey }),
  )
  for (const [ordinal, id] of ids.entries()) {
    corpus.register({ ...position, id, ordinal, text: "x" })
  }

  const capped = corpus.snapshot()
  expect(capped.records.map((record) => record.id)).toEqual(ids.slice(1))
  expect(capped.limited).toBe(true)
})

test("a message named by its ID stays searchable beyond the caps, in transcript order", () => {
  const corpus = createFindCorpus({ order })
  const named = { ...messageIDLeaf(position.messageID), anchorID: "part" }
  corpus.registerProjected(named)
  const ids = Array.from({ length: 2_049 }, (_, blockKey) =>
    findLeafID({ ...position, partID: "part", kind: "markdown", blockKey }),
  )
  for (const [ordinal, id] of ids.entries()) corpus.register({ ...position, id, ordinal, text: "x" })

  const capped = corpus.snapshot()
  expect(capped.records.map((record) => record.id)).toEqual([named.id, ...ids.slice(1)])
  expect(capped.limited).toBe(true)
})

test("the UTF-16 cap skips an oversized leaf but stops at the first older searchable leaf that will not fit", () => {
  const corpus = createFindCorpus({ order })
  const full = "🦊".repeat(256 * 1024)
  const ids = Array.from({ length: 5 }, (_, blockKey) =>
    findLeafID({ ...position, partID: "part", kind: "markdown", blockKey }),
  )
  const texts = ["a", full, "b", full + "x", "latest"]
  for (const [ordinal, id] of ids.entries()) {
    corpus.register({ ...position, id, ordinal, text: texts[ordinal] })
  }

  expect(corpus.snapshot()).toEqual({
    records: [{ id: ids[2], text: "b" }, { id: ids[4], text: "latest" }],
    limited: true,
  })
  expect(corpus.lookup(ids[3])?.text).toBe(texts[3])
})
