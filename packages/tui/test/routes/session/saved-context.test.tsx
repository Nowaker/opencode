import { expect, setDefaultTimeout, test } from "bun:test"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const messageID = "msg_0005"
const marked = (context: string) => `<!-- vibeterm-ledger:begin -->\n${context}\n<!-- vibeterm-ledger:end -->`
const written = `The goal is to ship.\n\n${marked("## User Prompts\n\n### msg_a\n> first wish\n\n### msg_b\n> second wish")}`

type Config = NonNullable<Parameters<typeof withApp>[0]["config"]>

async function answer(rig: Rig, text: string, summary: boolean) {
  await rig.ready("second answer")
  rig.emit({
    id: "evt_summary",
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id: messageID,
        sessionID,
        role: "assistant",
        parentID: "msg_0003",
        mode: "compaction",
        agent: "compaction",
        summary,
        providerID: "test",
        modelID: "model",
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: created + 10, completed: created + 20 },
        finish: "stop",
      },
    },
  })
  const part = { id: "prt_summary", sessionID, messageID, type: "text" as const, text, time: { start: created + 11, end: created + 12 } }
  rig.emit({ id: "evt_summary_text", type: "message.part.updated", properties: { sessionID, part, time: created } })
  await rig.until("the summary", () => rig.frame().includes("The goal is to ship."))
}

test("the saved context of a summary is one line until it is clicked", async () => {
  await withApp({ width: 100, height: 60 }, async (rig) => {
    await answer(rig, written, true)
    await rig.until("the line", () => rig.frame().includes("▸ Saved context · 2 records"))
    expect(rig.frame()).not.toContain("first wish")
    expect(rig.frame()).not.toContain("vibeterm-ledger")
    await rig.click("Saved context")
    await rig.until("the record", () => rig.frame().includes("second wish"))
    expect(rig.frame()).toContain("▾ Saved context")
    await rig.click("Saved context")
    await rig.until("the line again", () => !rig.frame().includes("second wish"))
  })
})

test("collapse_saved_context false shows it open, and a click still closes it", async () => {
  const config: Config = { transcript: { collapse_saved_context: false } }
  await withApp({ width: 100, height: 60, config }, async (rig) => {
    await answer(rig, written, true)
    await rig.until("the record", () => rig.frame().includes("second wish"))
    await rig.click("Saved context")
    await rig.until("the line", () => !rig.frame().includes("second wish"))
  })
})

test("find in chat looks into it and opens it on a match", async () => {
  await withApp({ width: 100, height: 60 }, async (rig) => {
    await answer(rig, written, true)
    await rig.until("the line", () => rig.frame().includes("▸ Saved context"))
    await rig.press("\x06")
    await rig.until("find", () => rig.frame().includes("Find in chat"))
    await rig.press("goal is")
    await rig.until("the match in the text", () => rig.frame().includes("1 match"))
    await rig.press("\r")
    await rig.until("the match shown", () => rig.frame().includes("1 of 1"))
    expect(rig.frame()).toContain("▸ Saved context")
    await rig.press("\x7f".repeat("goal is".length))
    await rig.press("second wish")
    await rig.until("the match in the record", () => rig.frame().includes("1 match"))
    await rig.press("\r")
    await rig.until("the open record", () => rig.frame().includes("▾ Saved context") && rig.frame().includes("first wish"))
  })
})

test("an ordinary answer that quotes the markers stays as written", async () => {
  await withApp({ width: 100, height: 60 }, async (rig) => {
    await answer(rig, written, false)
    await rig.until("the text", () => rig.frame().includes("second wish"))
    expect(rig.frame()).not.toContain("Saved context")
  })
})
