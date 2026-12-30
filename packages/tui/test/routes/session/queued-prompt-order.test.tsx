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

const asked = { agent: "build", model: { providerID: "test", modelID: "model" } }

function prompt(rig: Rig, id: string, seconds: number, body: string, profile: typeof asked = asked) {
  rig.emit({
    id: `evt_${id}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id,
        sessionID,
        role: "user",
        ...profile,
        time: { created: created + seconds * 1000 },
      },
    },
  })
  text(rig, id, body)
}

function step(rig: Rig, id: string, parentID: string, seconds: number, body: string, finish?: "tool-calls" | "stop", agent = "build") {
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
        mode: agent,
        agent,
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

test("footer.duration on prompts says how long one waited, unless it hardly did", async () => {
  const shown = async (footer: { time: string; duration: string }, texts: string[], not: string) =>
    withApp({ width: 100, config: { ...config, footer: { ...config.footer, ...footer } } }, async (rig) => {
      await rig.ready("second answer")
      prompt(rig, "msg_0010", 0, "start work")
      busy(rig)
      step(rig, "msg_0011", "msg_0010", 3, "step one", "tool-calls")
      prompt(rig, "msg_0012", 10, "one more thing")
      step(rig, "msg_0013", "msg_0012", 105, "step two", "stop")
      prompt(rig, "msg_0014", 110, "and another")
      step(rig, "msg_0015", "msg_0014", 140, "step three", "stop")
      await rig.until(texts.join(), () => shownInOrder(rig, texts))
      expect(rig.frame()).not.toContain(not)
    })
  await shown(
    { time: "user", duration: "user" },
    ["12:00:00 · turn started 12:00:03", "read mid-turn 12:01:45 after 1m 35s", "turn started 12:02:20 after 30.0s"],
    "after 3.0s",
  )
  await shown({ time: "none", duration: "user" }, ["read mid-turn after 1m 35s", "turn started after 30.0s"], "12:0")
  await shown({ time: "user", duration: "assistant" }, ["read mid-turn 12:01:45", "turn started 12:02:20"], "after")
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

test("a prompt the turn answered on its own model crosses out the one it asked for", async () => {
  await withApp({ width: 120, choices: true, config }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", 0, "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", 3, "step one", "tool-calls")
    prompt(rig, "msg_0012", 10, "try the other model", { agent: "plan", model: { providerID: "test", modelID: "other" } })
    prompt(rig, "msg_0013", 12, "never mind")
    const border = (row: string) => rig.fg("┃", row)
    await rig.until("each prompt in the color of the agent it asked for", () => {
      const colors = [border("try the other model"), border("never mind")]
      return colors.every(Boolean) && !Bun.deepEquals(colors[0], colors[1])
    })
    step(rig, "msg_0014", "msg_0013", 20, "step two", "stop")
    const footer = "Plan · Other → Build · Model · 2023-11-16 12:00:10 · read mid-turn 12:00:20"
    await rig.until("both profiles in the footer", () => shownInOrder(rig, ["try the other model", footer, "never mind", "step two"]))
    expect(rig.struck()).toEqual(["Plan · Other"])
    expect(border("try the other model")).toEqual(border("never mind"))
    await rig.evidence("queued-prompt-overruled")
  })
})

const other = { providerID: "test", modelID: "other" }

test.each([
  { name: "full", agent: "Hephaestus - Deep Agent", ran: "Sisyphus - ultraworker", model: other, footer: "Hephaestus - Deep Agent · Other → Sisyphus - Ultraworker · Model" },
  { name: "shortened", agent: "Hephaestus - Deep Agent", ran: "Sisyphus - ultraworker", model: other, footer: "Hephaestus · Other → Sisyphus · Model" },
  { name: "none", agent: "Hephaestus - Deep Agent", ran: "Sisyphus - ultraworker", model: other, footer: "Other → Model" },
  // Names that come out alike would leave a line that shows no difference.
  { name: "none", agent: "Hephaestus - Deep Agent", ran: "Sisyphus - ultraworker", model: asked.model, footer: "Hephaestus - Deep Agent · Model → Sisyphus - Ultraworker · Model" },
  { name: "shortened", agent: "Foo - One", ran: "Foo - Two", model: asked.model, footer: "Foo - One · Model → Foo - Two · Model" },
] as const)("agent_display.notices $name names what a prompt ran on: $footer", async ({ name, agent, ran, model, footer }) => {
  await withApp({ width: 140, choices: true, config: { ...config, agent_display: { notices: { name } } } }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", 0, "start work", { agent, model })
    step(rig, "msg_0011", "msg_0010", 3, "step one", "stop", ran)
    await rig.until("the footer", () => rig.frame().includes(" → "))
    expect(rig.frame()).toContain(`  ${footer} · 2023-11-16`)
    expect(rig.struck()).toEqual([footer.split(" → ")[0]])
  })
})

test.each([
  { name: "full", footer: "Build · second/model → Build · test/model" },
  { name: "none", footer: "second/model → test/model" },
] as const)("a prompt that ran on the same model of another provider names both providers: $footer", async ({ name, footer }) => {
  const providers = [{ id: "second", name: "Second", models: [{ id: "model", name: "Model", release_date: "2023-01-01" }] }]
  await withApp({ width: 140, providers, config: { ...config, agent_display: { notices: { name } } } }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", 0, "start work", { ...asked, model: { ...asked.model, providerID: "second" } })
    step(rig, "msg_0011", "msg_0010", 3, "step one", "stop")
    await rig.until("the footer", () => rig.frame().includes(" → "))
    expect(rig.frame()).toContain(`  ${footer} · 2023-11-16`)
  })
})
