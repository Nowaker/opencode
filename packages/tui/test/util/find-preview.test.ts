import { expect, test } from "bun:test"
import { projectFindPreview } from "../../src/routes/session/find-preview"
import { collapseHeadTail, collapseTail, collapseToolOutput } from "../../src/util/collapse-tool-output"

test("projects only the visible duplicate in a tail preview, using UTF-16 offsets", () => {
  const output = "🙂hit\nhidden\n🙂hit"
  const shown = collapseTail(output, 2, 100)
  const first = { start: 2, end: 5 }
  const last = { start: 15, end: 18 }

  const result = projectFindPreview(
    { kind: "clipped", slices: [{ sourceStart: 13, shownStart: 18, length: 5 }] },
    [first, last],
    first,
  )

  expect(result).toEqual({ ranges: [{ start: 20, end: 23 }], active: [] })
  expect(shown.slice(20, 23)).toBe("hit")
})

test("paints both visible fragments of an active multiline match without painting the gap", () => {
  const output = "ab\ncd\nHIDDEN\nx\nef\ngh"
  const shown = collapseHeadTail(output, 2, 5, 100)
  const match = { start: 1, end: 19 }

  const result = projectFindPreview(
    {
      kind: "clipped",
      slices: [
        { sourceStart: 0, shownStart: 0, length: 5 },
        { sourceStart: 15, shownStart: 21, length: 5 },
      ],
    },
    [match],
    match,
  )

  const fragments = [{ start: 1, end: 5 }, { start: 21, end: 25 }]
  expect(result).toEqual({ ranges: fragments, active: fragments })
  expect(fragments.map((fragment) => shown.slice(fragment.start, fragment.end))).toEqual(["b\ncd", "ef\ng"])
})

test("does not paint a synthetic ellipsis even when it coincides with the next source character", () => {
  const output = "🙂…rest"
  const shown = collapseToolOutput(output, 1, 2).output

  const result = projectFindPreview(
    { kind: "clipped", slices: [{ sourceStart: 0, shownStart: 0, length: 2 }] },
    [{ start: 0, end: 2 }, { start: 2, end: 3 }],
  )

  expect(shown).toBe("🙂…")
  expect(result).toEqual({ ranges: [{ start: 0, end: 2 }], active: [] })
})

test("passes through all full-output marks and preserves the selected match", () => {
  const ranges = [{ start: 2, end: 4 }, { start: 8, end: 10 }]
  const active = { start: 8, end: 10 }

  expect(projectFindPreview({ kind: "full" }, ranges, active)).toEqual({ ranges, active: [active] })
})

test("distinguishes unknown provenance from a known preview with no source text", () => {
  const ranges = [{ start: 0, end: 3 }]

  expect(projectFindPreview({ kind: "unknown" }, ranges)).toBeUndefined()
  expect(projectFindPreview({ kind: "clipped", slices: [] }, ranges)).toEqual({ ranges: [], active: [] })
})
