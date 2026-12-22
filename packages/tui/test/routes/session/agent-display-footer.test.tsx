import { expect, setDefaultTimeout, test } from "bun:test"
import { withApp } from "../../fixture/apply-revert"

setDefaultTimeout(60_000)

test.each([
  [true, "▣  Model · 2ms"],
  [false, "Model · 2ms"],
] as const)("a footer without the agent name, square %s, keeps its model click and actions button", async (square, text) => {
  await withApp({ width: 100, config: { agent_display: { footer: { name: "none", square } } } }, async (rig) => {
    await rig.ready("second answer")
    const footer = rig.frame().split("\n").find((line) => line.includes("Model · 2ms"))
    expect(footer?.trim()).toStartWith(text)
    expect(footer).toContain("[ actions ]")
    await rig.click("Model · 2ms")
    await rig.until("the model dialog", () => rig.frame().includes("Select model"))
  })
})
