import { expect, test } from "bun:test"
import { RGBA, TextAttributes, type TextChunk } from "@opentui/core"
import { highlightFindChunks } from "../../../src/routes/session/find-chunks"

const palette = {
  passive: { fg: RGBA.fromHex("#111111"), bg: RGBA.fromHex("#ffff00") },
  active: { fg: RGBA.fromHex("#eeeeee"), bg: RGBA.fromHex("#0044aa") },
}

test("styles adjacent hits across chunk boundaries without changing text, native styles, or links", () => {
  const linked: TextChunk = {
    __isChunk: true,
    text: "x🙂a",
    fg: RGBA.fromHex("#ffffff"),
    bg: RGBA.fromHex("#000000"),
    attributes: TextAttributes.UNDERLINE | TextAttributes.ITALIC,
    link: { url: "https://example.com/" },
  }
  const plain: TextChunk = { __isChunk: true, text: "bcz" }
  const active = { start: 3, end: 5 }

  const out = highlightFindChunks([linked, plain], [{ start: 1, end: 3 }, active, { start: 5, end: 6 }], active, palette)

  expect(out.map((chunk) => chunk.text).join("")).toBe("x🙂abcz")
  expect(out).toEqual([
    { ...linked, text: "x" },
    { ...linked, text: "🙂", ...palette.passive },
    { ...linked, text: "a", ...palette.active, attributes: TextAttributes.UNDERLINE | TextAttributes.ITALIC | TextAttributes.BOLD },
    { ...plain, text: "b", ...palette.active, attributes: TextAttributes.BOLD },
    { ...plain, text: "c", ...palette.passive },
    { ...plain, text: "z" },
  ])
})

test("keeps the union of overlapping hits and gives the active range precedence", () => {
  const chunk: TextChunk = { __isChunk: true, text: "abcdefg" }
  const active = { start: 2, end: 4 }

  const out = highlightFindChunks([chunk], [{ start: 1, end: 5 }, active, { start: 3, end: 6 }], active, palette)

  expect(out).toEqual([
    { ...chunk, text: "a" },
    { ...chunk, text: "b", ...palette.passive },
    { ...chunk, text: "cd", ...palette.active, attributes: TextAttributes.BOLD },
    { ...chunk, text: "ef", ...palette.passive },
    { ...chunk, text: "g" },
  ])
})

test("uses exact UTF-16 offsets for a combining-mark-only hit", () => {
  const chunk: TextChunk = { __isChunk: true, text: "e\u0301" }

  const out = highlightFindChunks([chunk], [{ start: 1, end: 2 }], undefined, palette)

  expect(out).toEqual([{ ...chunk, text: "e" }, { ...chunk, text: "\u0301", ...palette.passive }])
})

test("returns the original chunks when no range is supplied", () => {
  const chunks: TextChunk[] = [{ __isChunk: true, text: "plain" }]

  expect(highlightFindChunks(chunks, [], undefined, palette)).toBe(chunks)
})
