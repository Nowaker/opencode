/** @jsxImportSource @opentui/solid */
import { expect, setDefaultTimeout, test } from "bun:test"
import type { DialogContext } from "../../src/ui/dialog"
import { mountDialog } from "../fixture/dialog"

setDefaultTimeout(30_000)

test("a grouped list one line high shows the selected row, not the heading over it", async () => {
  const { DialogSelect } = await import("../../src/ui/dialog-select")
  await using app = await mountDialog(
    () => () => (
      <DialogSelect<string>
        title="Low"
        options={[
          { title: "apple", value: "apple", category: "Fruit" },
          { title: "pear", value: "pear", category: "Fruit" },
          { title: "leek", value: "leek", category: "Vegetables" },
        ]}
      />
    ),
    { width: 60, height: 12 },
  )
  const rig = app.rig
  const shows = (row: string) => rig.until(row, () => rig.frame().includes(row) && !rig.frame().includes("Fruit"))
  await shows("apple")
  await rig.press("down")
  await shows("pear")
  await rig.press("down")
  await rig.until("leek", () => rig.frame().includes("leek") && !rig.frame().includes("Vegetables"))
  await rig.press("up")
  await rig.press("up")
  await shows("apple")
})

test("a list that opens right after a frame, so before its own first one, shows the selected row too", async () => {
  const { DialogSelect } = await import("../../src/ui/dialog-select")
  let dialog!: DialogContext
  // One frame a second: the pass that scrolls to the selected row always comes before the list's first layout.
  await using app = await mountDialog(
    (context) => {
      dialog = context
      return () => <text>first</text>
    },
    { width: 60, height: 12, maxFps: 1 },
  )
  await app.rig.until("the first dialog", () => app.rig.frame().includes("first"))
  dialog.replace(() => (
    <DialogSelect<string> title="Low" options={[{ title: "apple", value: "apple", category: "Fruit" }]} />
  ))
  // Set after the list's own timer, so it fires after it.
  await new Promise((resolve) => setTimeout(resolve, 1))
  await app.rig.until("apple", () => app.rig.frame().includes("apple") && !app.rig.frame().includes("Fruit"))
})

test.each([
  { what: "the list starts on a later row", cursor: "leek", text: "pear", takes: "pear" },
  { what: "the row it was on still exists among the matches", cursor: "pear", text: "le", takes: "leek" },
])("Enter right after typing takes the first match, when $what", async ({ cursor, text, takes }) => {
  const { DialogSelect } = await import("../../src/ui/dialog-select")
  const taken: string[] = []
  await using app = await mountDialog(
    () => () => (
      <DialogSelect<string>
        title="Quick"
        initialCursor={cursor}
        options={["apple", "pear", "leek", "apple leaf"].map((value) => ({ title: value, value }))}
        onSelect={(option) => taken.push(option.value)}
      />
    ),
    { width: 60, height: 40 },
  )
  await app.rig.until("the list", () => app.rig.frame().includes("leek"))
  await app.rig.typeEnter(text)
  expect(taken).toEqual([takes])
})
