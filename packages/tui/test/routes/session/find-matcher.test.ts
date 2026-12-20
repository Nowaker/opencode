import { expect, test } from "bun:test"
import { searchRecords, type FindQuery } from "../../../src/routes/session/find-matcher"

const literal = { regex: false, caseSensitive: false, wholeWord: false } satisfies Omit<FindQuery, "text">

test("literal mode escapes metacharacters and keeps original UTF-16 offsets across records", () => {
  const result = searchRecords({ ...literal, text: "a+[.]\\" }, [
    { id: "z", text: "İ😀A+[.]\\ a+[.]\\" },
    { id: "split-start", text: "a+[" },
    { id: "split-end", text: ".]\\" },
    { id: "a", text: "a+[.]\\" },
  ], 10)

  expect(result).toEqual({ kind: "ok", limited: false, matches: [
    { id: "z", start: 3, end: 9 },
    { id: "z", start: 10, end: 16 },
    { id: "a", start: 0, end: 6 },
  ] })
})

test.each([
  ["astral letter before", "𐐀cat"],
  ["astral letter after", "cat𐐀"],
  ["astral number", "𝟘cat"],
  ["combining mark", "cat\u0301"],
  ["connector punctuation", "cat‿"],
  ["BMP letter", "écat"],
])("whole-word mode rejects a touching %s but accepts emoji and punctuation", (_, text) => {
  const result = searchRecords({ ...literal, text: "cat", wholeWord: true }, [
    { id: "adjacent", text },
    { id: "standalone", text: "😀cat!" },
  ], 10)

  expect(result).toEqual({ kind: "ok", limited: false, matches: [{ id: "standalone", start: 2, end: 5 }] })
})

test("a whole-word regex can backtrack from a rejected shorter alternative", () => {
  const result = searchRecords({ ...literal, regex: true, wholeWord: true, text: "cat|cater" }, [
    { id: "r", text: "CATER" },
  ], 10)

  expect(result).toEqual({ kind: "ok", limited: false, matches: [{ id: "r", start: 0, end: 5 }] })
})

test("case-sensitive regex leaves differently cased words unmatched", () => {
  const result = searchRecords({ ...literal, regex: true, caseSensitive: true, text: "[a-z]+" }, [
    { id: "r", text: "CAT" },
  ], 10)

  expect(result).toEqual({ kind: "ok", limited: false, matches: [] })
})

test("regex anchors match internal lines and only an explicit newline crosses the line break", () => {
  const result = searchRecords(
    { ...literal, regex: true, text: "^(?:cat\ndog|a.b)$" },
    [{ id: "r", text: "before\ncat\ndog\na\nb\naXb\nafter" }],
    10,
  )

  expect(result).toEqual({
    kind: "ok",
    limited: false,
    matches: [
      { id: "r", start: 7, end: 14 },
      { id: "r", start: 19, end: 22 },
    ],
  })
})

test("invalid regex remains invalid even if wrapping would balance its groups", () => {
  const result = searchRecords({ ...literal, regex: true, wholeWord: true, text: ")(x" }, [], 10)

  expect(result).toMatchObject({ kind: "invalid-pattern", reason: expect.stringMatching(/\S/) })
})

test("zero-width matches advance past astral characters without hiding later nonempty matches", () => {
  const result = searchRecords({ ...literal, regex: true, text: "(?=😀)|x|$" }, [
    { id: "r", text: "😀x" },
  ], 1)

  expect(result).toEqual({ kind: "ok", limited: false, matches: [{ id: "r", start: 2, end: 3 }] })
})

test.each([
  ["two fits exactly", "x", 2, false],
  ["two truncates across records", "xx", 2, true],
  ["zero truncates on the first hit", "x", 0, true],
] as const)("match cap: %s", (_, text, cap, limited) => {
  const result = searchRecords({ ...literal, text: "x" }, [{ id: "z", text: "x" }, { id: "a", text }], cap)

  expect(result).toEqual({ kind: "ok", limited, matches: cap === 0 ? [] : [
    { id: "z", start: 0, end: 1 },
    { id: "a", start: 0, end: 1 },
  ] })
})
