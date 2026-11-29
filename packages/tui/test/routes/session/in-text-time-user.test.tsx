import { expect, setDefaultTimeout, test } from "bun:test"
import { Locale } from "../../../src/util/locale"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"

setDefaultTimeout(60_000)

// Times convert in user-role messages no person typed: a notice, or one of Vibeterm's machine
// deliveries per the shared list (`src/util/content-class/deliveries.ts`). What a person typed,
// answered or pasted, and a delivery the list does not know, stays exactly as written.

const created = 1_700_000_000_000

function arrive(rig: Rig, id: string, text: string, ignored = false) {
  rig.emit({
    id: `evt_${id}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id,
        sessionID,
        role: "user",
        agent: "build",
        model: { providerID: "test", modelID: "model" },
        time: { created: created + 10 },
      },
    },
  })
  rig.emit({
    id: `evt_part_${id}`,
    type: "message.part.updated",
    properties: {
      sessionID,
      part: { id: `prt_${id}`, sessionID, messageID: id, type: "text", text, ...(ignored ? { ignored } : {}) },
      time: created,
    },
  })
}

const shown = (written: string) => Locale.inTextTime(Date.parse(written))

const delivery = (call: string, body: string) =>
  ["[vibeterm_metadata]", `call: ${call}`, "[/vibeterm_metadata]", "", "---", "", body].join("\n")

test("a typed prompt keeps its times; a session's delivery and a notice show them on the viewer's clock", async () => {
  const typed = "2026-11-28T09:00Z"
  const relayed = "2026-11-28T10:15Z"
  const noticed = "2026-11-28T11:30Z"
  await withApp({ width: 160 }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0101", `typed at ${typed}`)
    arrive(
      rig,
      "msg_0102",
      [
        "[vibeterm_metadata]",
        "call: vibeterm_prompt_session",
        "from_session:",
        "  id: ses_senderAbc123",
        "[/vibeterm_metadata]",
        "",
        "---",
        "",
        `relayed at ${relayed}`,
      ].join("\n"),
    )
    arrive(rig, "msg_0103", `noticed at ${noticed}`, true)
    await rig.until("all three messages", () => {
      const frame = rig.frame()
      return frame.includes("typed at") && frame.includes("relayed at") && frame.includes("noticed at")
    })
    await rig.until("the delivery and the notice on the viewer's clock", () => {
      const frame = rig.frame()
      return frame.includes(`relayed at ${shown(relayed)}`) && frame.includes(`noticed at ${shown(noticed)}`)
    })
    const frame = rig.frame()
    expect(frame).toContain(`typed at ${typed}`)
    expect(frame).not.toContain(relayed)
    expect(frame).not.toContain(noticed)

    // A click on the relayed time says what it was, rather than opening the message's actions.
    await rig.click(shown(relayed))
    await rig.until("the time detail", () => rig.frame().includes(`Written: ${relayed}`))
    rig.api.ui.dialog.clear()
    await rig.until("the time detail to close", () => !rig.frame().includes(`Written: ${relayed}`))
  })
})

test("a machine delivery naming no sender converts; a person's answer and an unknown call stay as written", async () => {
  const exited = "2026-11-28T12:45Z"
  const answered = "2026-11-28T13:20Z"
  const unknown = "2026-11-28T14:05Z"
  await withApp({ width: 160 }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0201", delivery("vibeterm_bash_exit", `exited at ${exited}`))
    arrive(rig, "msg_0202", delivery("vibeterm_async_question", `answered at ${answered}`))
    arrive(rig, "msg_0203", delivery("made_up_producer", `unknown at ${unknown}`))
    await rig.until("the machine delivery on the viewer's clock", () => rig.frame().includes(`exited at ${shown(exited)}`))
    await rig.until("all three messages", () => {
      const frame = rig.frame()
      return frame.includes("answered at") && frame.includes("unknown at")
    })
    const frame = rig.frame()
    expect(frame).not.toContain(exited)
    expect(frame).toContain(`answered at ${answered}`)
    expect(frame).toContain(`unknown at ${unknown}`)
  })
})
