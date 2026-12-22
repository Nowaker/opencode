import { expect, setDefaultTimeout, test } from "bun:test"
import { sessionID, withApp } from "../../fixture/apply-revert"

setDefaultTimeout(60_000)

test("the questions that end an answer show as a list, with their IDs, and Find reaches them", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const text = "second answer\n\n<!-- vibeterm-questions:begin -->\n- qst_port Which port\n- qst_two\n  - Q2 Scope (subagent: ses_child)\n<!-- vibeterm-questions:end -->"
    rig.emit({
      id: "evt_questions",
      type: "message.part.updated",
      properties: {
        sessionID,
        time: 1,
        part: { id: "prt_msg_0004", sessionID, messageID: "msg_0004", type: "text", text, time: { start: 1, end: 2 } },
      },
    })
    await rig.until("the question list", () => rig.frame().includes("1. qst_port Which port"))
    const frame = rig.frame()
    expect(frame).toContain("Questions:")
    expect(frame).toMatch(/2\. qst_two\s*\n\s+Q2 Scope \(subagent: ses_child\)/)
    expect(frame).not.toContain("vibeterm-questions")

    await rig.press("\x06")
    await rig.until("Find to take focus", () => rig.filterFocused() && rig.frame().includes("Find in chat"))
    await rig.press("qst_port")
    await rig.until("the list to match", () => /1 match/.test(rig.frame()))
  })
})
