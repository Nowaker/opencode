/** @jsxImportSource @opentui/solid */
import { expect, setDefaultTimeout, test } from "bun:test"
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
