import { expect, setDefaultTimeout, test } from "bun:test"
import { rgb, sessionID, withApp } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

test("a step says, dimly, how many messages the model did not get", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    expect(rig.frame()).not.toContain("The model didn't get")
    rig.emit({
      id: "evt_history_omitted",
      type: "message.updated",
      properties: {
        sessionID,
        info: {
          id: "msg_0004", sessionID, role: "assistant", parentID: "msg_0003", mode: "build", agent: "build",
          providerID: "test", modelID: "model", path: { cwd: directory, root: directory }, cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1_700_000_000_005, completed: 1_700_000_000_006 }, finish: "stop",
          historyOmitted: { messages: 2_460, of: 2_770, tokens: 1_890_000 },
        },
      },
    })
    await rig.until("the line", () => rig.frame().includes("The model didn't get 2,460 of 2,770 messages in this step"))
    expect(rig.fg("The model didn't get")).toEqual(rgb(rig.theme().textMuted))
  })
})
