import { expect, test } from "bun:test"
import { toolOutputPreview } from "../../src/util/collapse-tool-output"

test("head clipping maps only the retained UTF-16 prefix", () => {
  expect(toolOutputPreview("A😀BC", 2, 3)).toEqual({
    output: "A😀…",
    overflow: true,
    preview: { kind: "clipped", slices: [{ sourceStart: 0, shownStart: 0, length: 3 }] },
  })
  expect(toolOutputPreview("A😀\nlast", 1, 20)).toEqual({
    output: "A😀\n…",
    overflow: true,
    preview: { kind: "clipped", slices: [{ sourceStart: 0, shownStart: 0, length: 3 }] },
  })
})

test("head and tail clipping map both retained slices around synthetic text", () => {
  expect(toolOutputPreview("A😀BC\nhidden\nwx😀Z", 3, 9, true, 1)).toEqual({
    output: "A😀…\n(1 more line)\nx😀Z",
    overflow: true,
    preview: {
      kind: "clipped",
      slices: [
        { sourceStart: 0, shownStart: 0, length: 3 },
        { sourceStart: 14, shownStart: 19, length: 4 },
      ],
    },
  })
})

test("tail-only clipping maps the suffix, not the label", () => {
  expect(toolOutputPreview("first\nhidden\nwx😀Z", 2, 21, true)).toEqual({
    output: "(2 earlier lines)\nx😀Z",
    overflow: true,
    preview: { kind: "clipped", slices: [{ sourceStart: 14, shownStart: 18, length: 4 }] },
  })
  expect(toolOutputPreview("first\nlast", 1, 80, true)).toEqual({
    output: "(2 earlier lines)",
    overflow: true,
    preview: { kind: "clipped", slices: [] },
  })
})

test("zero lines hide all source; a fitting preview keeps all source", () => {
  expect(toolOutputPreview("😀", 0, 0, true, 2)).toEqual({
    output: "",
    overflow: true,
    preview: { kind: "clipped", slices: [] },
  })
  expect(toolOutputPreview("😀", 1, 1, true, 2)).toEqual({
    output: "😀",
    overflow: false,
    preview: { kind: "full" },
  })
})
