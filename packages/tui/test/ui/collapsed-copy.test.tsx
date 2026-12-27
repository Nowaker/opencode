/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { ScrollBoxRenderable, TextRenderable } from "@opentui/core"
import { testRender, type JSX } from "@opentui/solid"
import { copiedMessage, markCollapsed, selectedText } from "../../src/ui/collapsed-copy"

// Draws `view`, selects from one cell to another and hands the selection to `check`.
async function select(
  view: () => JSX.Element,
  range: { from: [number, number]; to: [number, number] },
  check: (selection: NonNullable<ReturnType<Awaited<ReturnType<typeof testRender>>["renderer"]["getSelection"]>>, frame: string) => void,
) {
  const app = await testRender(view, { width: 20, height: 12 })
  try {
    await app.renderOnce()
    const anchor = app.renderer.root.findDescendantById("anchor")
    if (!anchor) throw new Error("no anchor drawn")
    app.renderer.startSelection(anchor, ...range.from)
    app.renderer.updateSelection(undefined, ...range.to)
    check(app.renderer.getSelection()!, app.captureCharFrame())
  } finally {
    app.renderer.destroy()
  }
}

test("text cut off by a box, by the width or by an ellipsis copies the way it is drawn, and whole when expanded", async () => {
  const long = "abcdefghijklmnopqrstuvwxyz0123456789"
  await select(
    () => (
      <box flexDirection="column">
        <text id="anchor">First</text>
        <text height={1} wrapMode="none" truncate>
          {long}
        </text>
        <box maxHeight={2} overflow="hidden" flexShrink={0}>
          <text flexShrink={0}>{"one\ntwo\nthree\nfour"}</text>
        </box>
        <text wrapMode="none">{`x\t長い${long}\nshort`}</text>
        <text>Last</text>
      </box>
    ),
    { from: [0, 0], to: [4, 6] },
    (selection, frame) => {
      const drawn = frame.split("\n").slice(0, 7).map((row) => row.trimEnd())
      expect(drawn[1]).toBe("abcdefgh...123456789")
      const shown = selectedText(selection, "shown")
      expect(shown.text.split("\n").map((row) => row.replace("\t", "  "))).toEqual(drawn)
      expect(shown.hiddenLines).toBe(4)
      expect(selectedText(selection, "expanded")).toEqual({
        text: ["First", long, "one", "two", "three", "four", `x\t長い${long}`, "short", "Last"].join("\n"),
        hiddenLines: 0,
      })
      // Reading the copy leaves the selection as it was.
      expect(selectedText(selection, "shown")).toEqual(shown)
    },
  )
})

test("what is scrolled out of a scroll box is still copied, and counts as nothing hidden", async () => {
  const rows = Array.from({ length: 9 }, (_, index) => `row ${index + 1}`)
  await select(
    () => (
      <scrollbox height={4} ref={(box: ScrollBoxRenderable) => (box.verticalScrollBar.visible = false)}>
        <text id="anchor">{rows.join("\n")}</text>
      </scrollbox>
    ),
    { from: [0, 0], to: [5, 8] },
    (selection) => expect(selectedText(selection, "shown")).toEqual({ text: rows.join("\n"), hiddenLines: 0 }),
  )
})

test("an expanded copy puts a part in full before what is below it, and drops the hint but not the time", async () => {
  const mark = (read: Parameters<typeof markCollapsed>[1]) => (target: TextRenderable) => markCollapsed(target, read)
  await select(
    () => (
      <box flexDirection="column">
        <text id="anchor">First</text>
        <text ref={mark(() => ({ full: "a\nb\nc\nd", hiddenLines: 3 }))}>{"a\n…"}</text>
        <text marginTop={1} ref={mark(() => ({ hint: "Click to expand" }))}>
          Click to expand · 3s
        </text>
        <text marginTop={1} ref={mark(() => ({ hint: "Click to expand", full: "e\nf", hiddenLines: 2 }))}>
          Click to expand · 5s
        </text>
        <text marginTop={1}>Last</text>
      </box>
    ),
    { from: [0, 0], to: [4, 8] },
    (selection) => {
      expect(selectedText(selection, "shown")).toEqual({
        text: "First\na\n…\n\nClick to expand · 3s\n\nClick to expand · 5s\n\nLast",
        hiddenLines: 5,
      })
      expect(selectedText(selection, "expanded")).toEqual({
        text: "First\na\nb\nc\nd\n\n3s\n\ne\nf\n\n5s\n\nLast",
        hiddenLines: 0,
      })
    },
  )
})

test("the toast names the hidden lines a copy left out", () => {
  expect([0, 1, 12].map(copiedMessage)).toEqual([
    "Copied to clipboard",
    "Copied to clipboard without 1 hidden line",
    "Copied to clipboard without 12 hidden lines",
  ])
})
