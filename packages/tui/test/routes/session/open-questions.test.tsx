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

test("an ID in the list is clicked whole, and a time in a title shows and is found in local time", async () => {
  const question = "qst_29d4b3b2b001G4UCytwGnb5bMQ"
  const session = "ses_d63b75b4fffe55RYk6tGVpL6ds"
  await withApp({ width: 120, config: { datetime_format: { date: "YYYY-MM-DD", time: "HH:mm:ss" } } }, async (rig) => {
    await rig.ready("second answer")
    const at = "2020-01-02T10:33:52Z"
    const text = `second answer\n\n<!-- vibeterm-questions:begin -->\n- ${question} Restart at ${at} (subagent: ${session})\n<!-- vibeterm-questions:end -->`
    rig.emit({
      id: "evt_questions",
      type: "message.part.updated",
      properties: {
        sessionID,
        time: 1,
        part: { id: "prt_msg_0004", sessionID, messageID: "msg_0004", type: "text", text, time: { start: 1, end: 2 } },
      },
    })
    await rig.until("the question list", () => rig.frame().includes(`1. ${question} Restart at`))
    for (const id of [question, session]) {
      await rig.click(id)
      await rig.until(`${id} to be copied`, () => rig.copied.includes(id))
    }
    const shown = /Restart at (\S+ \S+)/.exec(rig.frame())?.[1]
    expect(shown).toMatch(/^\d{4}-\d\d-\d\d \d\d:33:52$/)

    await rig.press("\x06")
    await rig.until("Find to take focus", () => rig.filterFocused() && rig.frame().includes("Find in chat"))
    await rig.press(shown!)
    await rig.until("the shown time to match", () => /1 match/.test(rig.frame()))
  })
})

test("copying an answer from its actions copies the list as shown, not its markers", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const text = "second answer\n\n<!-- vibeterm-questions:begin -->\n- qst_port Which port\n<!-- vibeterm-questions:end -->"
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
    await rig.actions("second answer")
    await rig.click("Copy")
    await rig.until("the answer to be copied", () => rig.copied.length > 0)
    expect(rig.copied).toEqual(["second answer\n\nQuestions:\n1. qst_port Which port"])
  })
})
