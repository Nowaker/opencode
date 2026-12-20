import { expect, test } from "bun:test"
import { createEffect, createRoot, createSignal } from "solid-js"
import type { FindMatch } from "../../../src/routes/session/find-matcher"
import { createFindState } from "../../../src/routes/session/find-state"

function fixture(options?: Pick<Parameters<typeof createFindState>[0], "pick" | "older" | "order">) {
  return createRoot((dispose) => {
    const [routeID, setRouteID] = createSignal("session-a")
    const [corpus, setCorpus] = createSignal({
      records: [{ id: "first", text: "x x" }, { id: "last", text: "x" }],
      limited: false,
    })
    const jumps: FindMatch[] = []
    const find = createFindState({ corpus, routeID, ...options, jump: (match) => jumps.push(match) })
    find.open()
    return { find, jumps, setCorpus, setRouteID, dispose }
  })
}

function until(predicate: () => boolean) {
  return new Promise<void>((resolve, reject) => {
    createRoot((dispose) => {
      const deadline = setTimeout(() => {
        dispose()
        reject(new Error("Find state did not reach the expected condition"))
      }, 2_000)
      createEffect(() => {
        if (!predicate()) return
        clearTimeout(deadline)
        dispose()
        resolve()
      })
    })
  })
}

test("a pending jump uses only the last direction and navigation wraps without dropping highlights", async () => {
  const { find, jumps, dispose } = fixture()
  try {
    const ready = until(() => find.state().kind === "ready")
    find.setQuery("x")
    find.step("next")
    find.step("prev")
    expect(find.state().kind).toBe("working")
    await ready
    expect(jumps).toEqual([{ id: "last", start: 0, end: 1 }])

    find.step("next")
    expect(find.active()).toEqual({ id: "first", start: 0, end: 1 })
    find.step("prev")
    expect(find.active()).toEqual({ id: "last", start: 0, end: 1 })
    expect(find.count()).toBe(3)
  } finally {
    dispose()
  }
})

test("prepending history preserves the selected occurrence without jumping", async () => {
  const { find, jumps, setCorpus, dispose } = fixture()
  try {
    const initial = until(() => find.count() === 3)
    find.setQuery("x")
    await initial
    const selected = { id: "first", start: 2, end: 3 }
    find.select(selected)

    const refreshed = until(() => find.count() === 4)
    setCorpus({ records: [{ id: "older", text: "x" }, { id: "first", text: "x x" }, { id: "last", text: "x!" }], limited: true })
    expect(find.count()).toBe(3)
    await refreshed
    expect(find.active()).toEqual(selected)
    expect(find.activeIndex()).toBe(2)
    expect(jumps).toEqual([selected])
    expect(find.limited()).toBe(true)
  } finally {
    dispose()
  }
})

test("viewport policy chooses the first jump and can refuse a wrap across incomplete coverage", async () => {
  const { find, jumps, setCorpus, dispose } = fixture({ pick: ({ hits, activeIndex, direction, limited }) => {
    if (direction !== "next") return
    if (activeIndex < 0) return hits[1]
    return hits[activeIndex + 1] ?? (limited ? undefined : hits[0])
  } })
  try {
    setCorpus({ records: [{ id: "viewport", text: "x x" }], limited: true })
    const ready = until(() => find.state().kind === "ready")
    find.setQuery("x")
    find.step("next")
    await ready
    find.step("next")
    expect(jumps).toEqual([{ id: "viewport", start: 2, end: 3 }])
  } finally {
    dispose()
  }
})

test("highlight offsets belong only to the searched leaf text and current query", async () => {
  const { find, setCorpus, dispose } = fixture()
  const original = "red then blue"
  const edited = "blue then red"
  const redAtEnd = { id: "leaf", start: 10, end: 13 }
  try {
    setCorpus({ records: [{ id: "leaf", text: original }, { id: "other", text: "green" }], limited: false })
    const initial = until(() => find.state().kind === "ready")
    find.setQuery("red")
    await initial
    expect(find.searchedText("other")).toBeUndefined()

    const refreshed = until(() => find.state().kind === "ready" && find.matches()[0]?.start === 10)
    setCorpus({ records: [{ id: "leaf", text: edited }], limited: false })
    expect(find.searchedText("leaf")).toBe(original)
    expect(find.matchesFor("leaf", edited)).toEqual([])
    expect(find.matchesFor("leaf", original)).toEqual([{ id: "leaf", start: 0, end: 3 }])
    await refreshed
    expect(find.searchedText("leaf")).toBe(edited)
    expect(find.matchesFor("leaf", edited)).toEqual([redAtEnd])
    expect(find.matchesFor("leaf", original)).toEqual([])

    find.setQuery("blue")
    expect(find.searchedText("leaf")).toBeUndefined()
    expect(find.matchesFor("leaf", edited)).toEqual([])
    await until(() => find.state().kind === "ready")
    expect(find.matchesFor("leaf", edited)).toEqual([{ id: "leaf", start: 0, end: 4 }])
  } finally {
    dispose()
  }
})

test("older hits interleave with pinned loaded hits and yield to a loaded snapshot even on a miss", async () => {
  const [older, setOlder] = createSignal<readonly { match: FindMatch; text: string }[]>([])
  const { find, setCorpus, jumps, dispose } = fixture({ older, order: (a, b) => a.id.localeCompare(b.id) || a.start - b.start })
  const loaded = [{ id: "1-pinned", text: "x" }, { id: "3-latest", text: "x" }]
  const old = { match: { id: "2-older", start: 2, end: 3 }, text: "? x" }
  try {
    setCorpus({ records: loaded, limited: false })
    const ready = until(() => find.state().kind === "ready")
    find.setQuery("x")
    await ready

    setOlder([old, old, { match: { id: "1-pinned", start: 2, end: 3 }, text: "? x" }])
    expect(find.state().kind).toBe("ready")
    expect(find.matches().map((hit) => hit.id)).toEqual(["1-pinned", "2-older", "3-latest"])
    expect(find.matchesFor(old.match.id, old.text)).toEqual([old.match])
    find.select(old.match)

    const refresh = until(() => find.state().kind === "ready" && find.count() === 4)
    setCorpus({ records: [...loaded, { id: "4-stream", text: "x" }], limited: false })
    await refresh
    expect(find.active()).toEqual(old.match)
    expect(jumps).toEqual([old.match])

    const materialized = until(() => find.state().kind === "ready" && find.count() === 2)
    setCorpus({ records: [...loaded, { id: old.match.id, text: "no hit" }], limited: false })
    expect(find.searchedText(old.match.id)).toBe(old.text)
    await materialized
    expect(find.searchedText(old.match.id)).toBeUndefined()
    expect(find.active()).toBeUndefined()
  } finally {
    dispose()
  }
})

test("default navigation does not wrap at either edge of a capped corpus", async () => {
  const { find, jumps, setCorpus, dispose } = fixture()
  try {
    setCorpus({ records: [{ id: "viewport", text: "x x" }], limited: true })
    const ready = until(() => find.state().kind === "ready")
    find.setQuery("x")
    await ready
    find.step("next")
    find.step("prev")
    find.step("next")
    find.step("next")
    expect(jumps).toEqual([{ id: "viewport", start: 0, end: 1 }, { id: "viewport", start: 2, end: 3 }])
  } finally {
    dispose()
  }
})

test("changing routes drops pending jumps, and a mode change clears old matches before settling", async () => {
  const { find, jumps, setRouteID, dispose } = fixture()
  try {
    find.setQuery("x")
    find.step("next")
    setRouteID("session-b")
    expect(find.isOpen()).toBe(false)

    const ready = until(() => find.count() === 3)
    find.open()
    await ready
    expect(jumps).toEqual([])

    find.setQuery("[")
    find.toggleMode("regex")
    expect(find.matches()).toEqual([])
    expect(find.state().kind).toBe("working")
    await until(() => find.state().kind === "error")
    expect(find.state()).toMatchObject({ kind: "error", error: "invalid-pattern" })
  } finally {
    dispose()
  }
})

test("empty, oversized, and completed no-hit queries remain distinct", async () => {
  const { find, dispose } = fixture()
  try {
    expect(find.state().kind).toBe("empty")
    const oversized = "x".repeat(10_000)
    find.setQuery(oversized)
    expect(find.state()).toEqual({ kind: "error", error: "query-too-long" })
    expect(find.query().text).toBe(oversized)

    const ready = until(() => find.state().kind === "ready")
    find.setQuery("absent")
    await ready
    expect(find.count()).toBe(0)
  } finally {
    dispose()
  }
})
