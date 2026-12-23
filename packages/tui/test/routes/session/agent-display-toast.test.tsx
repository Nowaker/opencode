import { expect, setDefaultTimeout, test } from "bun:test"
import { withApp } from "../../fixture/apply-revert"

setDefaultTimeout(60_000)

const agent = "Hephaestus - deep agent"
const parts = ["[BG] scan", { agent, before: " (", after: ")" }, " - 3s"]

test.each([
  ["full", parts, "[BG] scan (Hephaestus - deep agent) - 3s"],
  ["shortened", parts, "[BG] scan (Hephaestus) - 3s"],
  ["none", parts, "[BG] scan - 3s"],
  ["none", undefined, "[BG] scan (Hephaestus - deep agent) - 3s"],
] as const)("agent_display.notices %s decides the agents in a plugin's pop-up, pieces %j", async (name, pieces, text) => {
  await withApp({ width: 120, config: { agent_display: { notices: { name } } } }, async (rig) => {
    await rig.ready("second answer")
    rig.emit({
      id: "evt_toast",
      type: "tui.toast.show",
      properties: { message: `[BG] scan (${agent}) - 3s`, parts: pieces && [...pieces], variant: "info", duration: 60_000 },
    })
    await rig.until("the pop-up", () => rig.frame().includes("[BG] scan"))
    expect(rig.frame()).toContain(text)
  })
})
