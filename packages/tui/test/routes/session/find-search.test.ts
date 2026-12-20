import { expect, test } from "bun:test"
import { runFindSearch } from "../../../src/routes/session/find-search"

const query = { text: "x", regex: true, caseSensitive: true, wholeWord: false }

test("returns offsets from the worker and caps the returned matches", async () => {
  const result = await runFindSearch(query, [{ id: "message", text: " " + "x".repeat(1_001) }], new AbortController().signal)

  expect(result).toEqual({
    kind: "ok",
    limited: true,
    matches: Array.from({ length: 1_000 }, (_, index) => ({ id: "message", start: index + 1, end: index + 2 })),
  })
})

test("returns cancelled when the signal is already aborted", async () => {
  expect(await runFindSearch(query, [], AbortSignal.abort())).toEqual({ kind: "cancelled" })
})

test("returns cancelled when a posted search is aborted before its reply", async () => {
  const controller = new AbortController()
  const pending = runFindSearch(query, [{ id: "message", text: "x" }], controller.signal)
  controller.abort()

  expect(await pending).toEqual({ kind: "cancelled" })
})
