import { expect, setDefaultTimeout, test } from "bun:test"
import { ENTER, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = new Date(2023, 10, 16, 12, 0, 0).getTime()
const config = {
  footer: { time: "user", message_id: "none" },
  datetime_format: { date: "YYYY-MM-DD", time: "HH:mm:ss" },
} as const

function text(rig: Rig, messageID: string, body: string) {
  rig.emit({
    id: `evt_part_${messageID}`,
    type: "message.part.updated",
    properties: {
      sessionID,
      time: created,
      part: { id: `prt_${messageID}`, sessionID, messageID, type: "text", text: body, time: { start: created, end: created } },
    },
  })
}

function prompt(rig: Rig, id: string, seconds: number, body: string) {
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
        time: { created: created + seconds * 1000 },
      },
    },
  })
  text(rig, id, body)
}

function step(rig: Rig, id: string, parentID: string, seconds: number, body: string, finish?: "tool-calls" | "stop") {
  const at = created + seconds * 1000
  rig.emit({
    id: `evt_${id}_${finish ?? "running"}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id,
        sessionID,
        role: "assistant",
        parentID,
        mode: "build",
        agent: "build",
        providerID: "test",
        modelID: "model",
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: finish ? { created: at, completed: at + 500 } : { created: at },
        ...(finish ? { finish } : {}),
      },
    },
  })
  text(rig, id, body)
}

const busy = (rig: Rig) =>
  rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })

const shownInOrder = (rig: Rig, texts: string[]) => {
  const rows = texts.map((item) => rig.frame().indexOf(item))
  return rows.every((row, index) => row !== -1 && (index === 0 || row > rows[index - 1]))
}

test("a queued prompt stays at the bottom with its arrival time, then sits before the step that read it", async () => {
  await withApp({ width: 100, config }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", 0, "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", 3, "step one", "tool-calls")
    prompt(rig, "msg_0012", 10, "one more thing")
    step(rig, "msg_0013", "msg_0010", 20, "step two", "tool-calls")
    await rig.until("the queued prompt below the step that ran without it", () =>
      shownInOrder(rig, ["start work", "2023-11-16 12:00:00 · turn started 12:00:03", "step one", "step two", "one more thing", " QUEUED  2023-11-16 12:00:10"]),
    )
    await rig.evidence("queued-prompt-waiting")

    step(rig, "msg_0014", "msg_0012", 30, "step three", "stop")
    await rig.until("the read prompt above the step that read it", () =>
      shownInOrder(rig, ["step one", "step two", "one more thing", "2023-11-16 12:00:10 · read mid-turn 12:00:30", "step three"]),
    )
    expect(rig.frame()).not.toContain("QUEUED")
    await rig.evidence("queued-prompt-read")
  })
})

test("a resubmitted input keeps its place while a prompt waits below the step it started", async () => {
  await withApp({ width: 100, config }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", 0, "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", 3, "step one", "tool-calls")
    rig.emit({
      id: "evt_msg_0012",
      type: "message.updated",
      properties: {
        sessionID,
        info: {
          id: "msg_0012",
          sessionID,
          role: "user",
          agent: "build",
          model: { providerID: "other", modelID: "route" },
          time: { created: created + 5000 },
          resubmittedFrom: "msg_0010",
        },
      },
    })
    prompt(rig, "msg_0013", 10, "one more thing")
    step(rig, "msg_0014", "msg_0012", 20, "linked step", "tool-calls")
    await rig.until("the resubmitted row before its step and the waiting prompt below both", () =>
      shownInOrder(rig, ["start work", "step one", "other/route", "linked step", "one more thing", " QUEUED  2023-11-16 12:00:10"]),
    )
    const linked = rig.frame().split("\n").filter((row) => row.includes("other/route"))
    expect(linked).toHaveLength(1)
    expect(linked[0]?.trimEnd().endsWith("resubmitted")).toBe(true)
  })
})

test("without prompt times the badge stands alone and only a mid-turn read is named", async () => {
  await withApp({ width: 100, config: { ...config, footer: { time: "none" } } }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", 0, "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", 3, "step one", "tool-calls")
    prompt(rig, "msg_0012", 10, "one more thing")
    step(rig, "msg_0013", "msg_0012", 20, "step two", "tool-calls")
    prompt(rig, "msg_0014", 30, "and another")
    step(rig, "msg_0015", "msg_0012", 40, "step three", "tool-calls")
    await rig.until("both prompts", () => shownInOrder(rig, ["one more thing", "read mid-turn", "step two", "step three", "and another", "QUEUED"]))
    expect(rig.frame()).not.toContain("turn started")
    expect(rig.frame()).not.toContain("12:00")
  })
})

test("Find steps through a moved prompt where it is drawn, not where it is stored", async () => {
  await withApp({ width: 100, config }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", 0, "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", 3, "step one", "tool-calls")
    prompt(rig, "msg_0012", 10, "needle in the prompt")
    step(rig, "msg_0013", "msg_0010", 20, "needle in the step", "tool-calls")
    await rig.until("the queued prompt below the step", () => shownInOrder(rig, ["needle in the step", "needle in the prompt"]))
    await rig.press("\x06")
    await rig.until("Find to take focus", () => rig.filterFocused() && rig.frame().includes("Find in chat"))
    await rig.press("needle")
    await rig.until("both matches", () => rig.frame().includes("2 matches"))
    const active = (row: string) => () => rig.hasBackground("needle", row, rig.theme().primary)
    await rig.press(ENTER)
    await rig.until("the step's match first", active("needle in the step"))
    await rig.press(ENTER)
    await rig.until("the prompt's match after it", active("needle in the prompt"))
    await rig.click("Prev")
    await rig.until("the step's match before it", active("needle in the step"))
  })
})
