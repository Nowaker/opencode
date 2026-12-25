/** @jsxImportSource @opentui/solid */
import { setDefaultTimeout, test } from "bun:test"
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
