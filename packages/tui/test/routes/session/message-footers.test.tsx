import { expect, setDefaultTimeout, spyOn, test } from "bun:test"
import type { Part, SessionStatus, UserMessage } from "@opencode-ai/sdk/v2"
import { TextBufferView } from "@opentui/core"
import { createRoot, createSignal } from "solid-js"
import type { NextTurnProfile, NextTurnSource } from "../../../src/component/prompt/next-turn"
import { createFooterLayout, type FooterDetail } from "../../../src/routes/session/message-footer"
import { parseProvenanceBlock } from "../../../src/util/vibeterm-provenance"
import { ENTER, rgb, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { wait, withPrompt, type PromptRig } from "../../fixture/prompt-app"
import { directory, json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = new Date(2023, 10, 16, 12, 0, 0).getTime()
const datetime_format = { date: "YYYY-MM-DD", time: "HH:mm:ss" } as const
const everything = {
  agent: "all", model: "all", variant: "all", machine: "all", time: "all", duration: "all", total: "all", message_id: "all",
} as const
// Every footer element on, models by ID, and the square alone standing for the agent.
const config = { footer: everything, datetime_format, model_label: "id", agent_display: { footer: { name: "none", square: true } } } as const
const other = { providerID: "test", modelID: "other", variant: "high" }

type Sent = { at?: number; agent?: string; model?: UserMessage["model"]; machine?: string; resubmittedFrom?: string }

function user(id: string, sent: Sent = {}): UserMessage {
  return {
    id,
    sessionID,
    role: "user",
    agent: sent.agent ?? "build",
    model: sent.model ?? other,
    time: { created: created + (sent.at ?? 0) * 1000 },
    ...(sent.resubmittedFrom ? { resubmittedFrom: sent.resubmittedFrom } : {}),
    ...(sent.machine
      ? { vibeterm: { creator: { machineId: "id-machine", machine: sent.machine, hostname: null, platform: "linux", objectId: id, at: created, source: "stamped" } } }
      : {}),
  }
}

function send(rig: Rig, id: string, part: Partial<Extract<Part, { type: "text" }>> | { type: "compaction"; auto: boolean }, sent?: Sent) {
  rig.emit({ id: `evt_${id}`, type: "message.updated", properties: { sessionID, info: user(id, sent) } })
  rig.emit({
    id: `evt_prt_${id}`,
    type: "message.part.updated",
    properties: { sessionID, time: created, part: { id: `prt_${id}`, sessionID, messageID: id, type: "text", text: "", ...part } as Part },
  })
}

function step(rig: Rig, id: string, parentID: string, at: number, ran: { agent?: string; modelID?: string; effectiveModelID?: string; variant?: string; finish?: "tool-calls" | "stop"; running?: boolean; summary?: boolean } = {}) {
  const start = created + at * 1000
  rig.emit({
    id: `evt_${id}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id, sessionID, role: "assistant", parentID,
        mode: ran.agent ?? "build", agent: ran.agent ?? "build", providerID: "test", modelID: ran.modelID ?? "other",
        ...(ran.effectiveModelID ? { effectiveModelID: ran.effectiveModelID } : {}),
        ...(ran.variant ? { variant: ran.variant } : {}),
        ...(ran.summary ? { summary: true } : {}),
        path: { cwd: directory, root: directory }, cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        ...(ran.running ? { time: { created: start } } : { time: { created: start, completed: start + 500 }, finish: ran.finish ?? "stop" }),
      },
    },
  })
}

const status = (rig: Rig, value: SessionStatus) =>
  rig.emit({ id: `evt_status_${JSON.stringify(value)}`, type: "session.status", properties: { sessionID, status: value } })

// A message's rows from its first line on, without bars, buttons and padding.
function footerRows(rig: { frame(): string }, body: string) {
  const lines = rig.frame().split("\n").map((line) => line.replace("[ actions ]", ""))
  const start = lines.findIndex((line) => line.includes(body))
  const rows = lines.slice(start + 1)
  const end = rows.findIndex((line) => !line.includes("┃"))
  return rows.slice(0, end === -1 ? undefined : end).map((line) => line.replaceAll("┃", "").trim())
}
// Word wrap can break a date or time after a "-" or a ":", where no space was.
const footerOf = (rig: { frame(): string }, body: string) =>
  footerRows(rig, body).filter(Boolean).join(" ").replace(/(\d[-:]) (?=\d)/g, "$1")
const count = (rig: { frame(): string }, text: string) => rig.frame().split(text).length - 1

const delivered = (fields: string, body: string) => {
  const block = `[vibeterm_metadata]\n${fields}\n[/vibeterm_metadata]`
  const text = `${block}\n\n---\n\n${body}`
  return { text, metadata: { vibeterm: { schema: 1, provenance: { block, entries: parseProvenanceBlock(block), modelText: text } } } }
}

test("every kind of prompt names its profile, time, machine and ID after its badge; a notice names no model", async () => {
  await withApp({ width: 140, height: 90, choices: true, config }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0010", { text: "typed words" }, { machine: "mini" })
    step(rig, "msg_0011", "msg_0010", 95, { variant: "high", running: true })
    const kinds = [
      ["msg_0012", { text: "waits its turn" }, " QUEUED "],
      ["msg_0013", delivered("call: vibeterm_prompt_session\nwake: never", "from a session"), " INBOX "],
      ["msg_0014", delivered("call: vibeterm_prompt_session\nwake: later", "wakes later"), " INBOX - wakes 12:30:14 "],
      ["msg_0015", delivered("call: vibeterm_answer_question\nanswered_by: human", "an answer"), " QUEUED "],
      ["msg_0016", { text: "written by a tool", synthetic: true }, ""],
    ] as const
    status(rig, { type: "busy" })
    for (const [index, [id, part]] of kinds.entries()) send(rig, id, part, { at: 100 + index, machine: "mini" })
    send(rig, "msg_0017", { text: "only for the reader", ignored: true }, { at: 105, machine: "mini" })
    // The turn's step is still running, so what came after it waits.
    await rig.until("the notice", () => rig.frame().includes("msg_0017"))
    expect(footerOf(rig, "typed words")).toBe("▣  test/other · high · 2023-11-16 12:00:00 · turn started 12:01:35 after 1m 35s · @mini · msg_0010")
    expect(footerOf(rig, "only for the reader")).toBe("2023-11-16 12:01:45 · @mini · msg_0017")
    for (const id of ["msg_0010", ...kinds.map(([id]) => id), "msg_0017"]) expect(count(rig, id)).toBe(1)
    for (const [index, [id, part, badge]] of kinds.entries()) {
      const at = `2023-11-16 12:01:4${index}`
      const footer = footerOf(rig, part.text.split("\n").at(-1)!)
      expect(footer).toEndWith(`▣  test/other · high · ${at} · @mini · ${id}`)
      if (badge.includes("INBOX")) expect(footer).toStartWith("INBOX")
    }
    expect(rig.fg("▣", "turn started")).toEqual(rig.fg("┃", "typed words"))
    status(rig, { type: "idle", paused: { at: created, mode: "soft", state: "paused", source: { kind: "tui" } } })
    await rig.until("the held prompt", () => rig.frame().includes(" PAUSED  ▣  test/other · high · 2023-11-16 12:01:40"))
  })
})

test("footer keys that are unset leave a prompt's footer as it was, and variant alone adds only the variant", async () => {
  for (const [footer, expected] of [
    [{ time: "user" }, "2023-11-16 12:00:00"],
    [{ time: "user", variant: "all" }, "high · 2023-11-16 12:00:00"],
    [{ time: "user", agent: "all", model: "assistant" }, "▣  Build · 2023-11-16 12:00:00"],
    [{ time: "user", agent: "none", model: "user" }, "Other · 2023-11-16 12:00:00"],
  ] as const)
    await withApp({ width: 140, choices: true, config: { footer, datetime_format } }, async (rig) => {
      await rig.ready("second answer")
      send(rig, "msg_0010", { text: "typed words" })
      await rig.until("the footer", () => footerOf(rig, "typed words") !== "")
      expect(footerOf(rig, "typed words")).toBe(expected)
    })
})

test.each([
  [{}, "Plan · Other · high → Build · Model · 2023-11-16 12:00:00"],
  [{ model: "all", variant: "all" }, "Plan · Other · high → Build · Model · 2023-11-16 12:00:00"],
  [{ agent: "all" }, "▣  Plan · Other · high → Build · Model · 2023-11-16 12:00:00"],
  [{ agent: "assistant" }, "Other · high → Model · 2023-11-16 12:00:00"],
  [{ agent: "none", variant: "none" }, "Other → Model · 2023-11-16 12:00:00"],
  [{ model: "none", variant: "none" }, "Plan → Build · 2023-11-16 12:00:00"],
  // Nothing left to compare: what it ran on, as far as it is selected.
  [{ agent: "none", model: "none", variant: "all" }, "2023-11-16 12:00:00"],
] as const)("a prompt that ran on something else says so once, within footer %o", async (footer, expected) => {
  await withApp({ width: 140, choices: true, config: { footer: { time: "user", ...footer }, datetime_format } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0010", { text: "typed words" }, { agent: "plan" })
    await rig.until("the prompt in the color of the agent it asked for", () => rig.fg("┃", "typed words")?.join() === rgb(rig.theme().accent).join())
    step(rig, "msg_0011", "msg_0010", 0, { modelID: "model" })
    await rig.until("the read prompt", () => rig.fg("┃", "typed words")?.join() === rgb(rig.theme().secondary).join())
    expect(footerOf(rig, "typed words").replace(" · turn started 12:00:00", "")).toBe(expected)
  })
})

test.each([60, 140])("a waiting prompt keeps its height at %i columns when it is read, and the wait is cut off first", async (width) => {
  await withApp({ width, height: 60, choices: true, config }, async (rig) => {
    await rig.ready("second answer")
    const running = (rig: Rig) => {
      step(rig, "msg_0011", "msg_0010", 1, { running: true })
      rig.emit({ id: "evt_call", type: "message.part.updated", properties: { sessionID, time: created, part: {
        id: "prt_call", sessionID, messageID: "msg_0011", type: "tool", callID: "call_1", tool: "bash",
        state: { status: "running", input: { command: "sleep 100" }, time: { start: created + 1000 } },
      } } })
    }
    send(rig, "msg_0010", { text: "start work" })
    running(rig)
    status(rig, { type: "busy" })
    send(rig, "msg_0012", { text: "one more thing" }, { at: 10, machine: "mini" })
    await rig.until("the queued prompt", () => footerOf(rig, "one more thing").includes("msg_0012"))
    // Its height follows the measured width, which is known once a frame was laid out.
    const waited = await settled(rig, "one more thing")
    expect(footerOf(rig, "one more thing")).toStartWith("QUEUED  ▣  test/other · high · 2023-11-16 12:00:10")
    if (width === 60) expect(rig.frame()).not.toContain("· waits")
    if (width === 140) expect(footerOf(rig, "one more thing")).toContain("msg_0012 · waits")
    step(rig, "msg_0011", "msg_0010", 1, { finish: "tool-calls" })
    step(rig, "msg_0013", "msg_0012", 105, { variant: "high" })
    await rig.until("the read prompt", () => footerOf(rig, "one more thing").includes("read mid-turn"))
    expect(footerOf(rig, "one more thing")).toContain("read mid-turn 12:01:45 after 1m 35s")
    expect(footerRows(rig, "one more thing")).toHaveLength(waited)
  })
  // One that was read before it was first drawn takes only the rows it fills: a blank line above and one below.
  await withApp({ width, height: 60, choices: true, config, history: (_url, messages) => json(messages) }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the read prompt", () => footerOf(rig, "second question").includes("msg_0003"))
    const rows = footerRows(rig, "second question")
    expect(rows.slice(1, -1).every(Boolean)).toBe(true)
  })
})

// The rows of a message once two frames in a row agree.
async function settled(rig: Rig, body: string) {
  let rows = -1
  await rig.until("a settled layout", () => {
    const before = rows
    rows = footerRows(rig, body).length
    if (rows !== before) rig.api.renderer.requestRender()
    return rows === before
  })
  return rows
}

// Times of the day, whole on one row of the screen: the raw rows, nothing joined or replaced.
const wholeTimes = (rig: { frame(): string }) =>
  rig.frame().split("\n").reduce((sum, row) => sum + (row.match(/\b\d{1,2}:\d\d [AP]M/g)?.length ?? 0), 0)

test("at 60 columns no prompt footer splits a time, wherever the row ends", async () => {
  const clock = { ...config, datetime_format: { date: "YYYY-MM-DD", time: "h:mm A" }, footer: { ...everything, machine: "none" } } as const
  const now = (Date.now() - created) / 1000
  await withApp({ width: 60, height: 130, choices: true, config: clock }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0010", { text: "start work" }, { at: now - 100 })
    step(rig, "msg_0011", "msg_0010", now - 99, { running: true })
    status(rig, { type: "busy" })
    // Each model name is a column longer, so the end of the row meets the time at every column of it.
    const sent = Array.from({ length: 10 }, (_, index) => `msg_01${index + 10}`)
    for (const [index, id] of sent.entries()) {
      const model = { providerID: "test", modelID: "m".repeat(index + 6), variant: "high" }
      send(rig, id, index % 2 ? { text: id.replace("msg", "words") } : delivered("call: vibeterm_prompt_session\nwake: never", id.replace("msg", "words")), { at: now - 50 + index, model })
    }
    await rig.until("the last prompt", () => rig.frame().includes(sent.at(-1)!))
    await settled(rig, "words_0119")
    // Whatever stands above the first of them has times of its own.
    const counted = () => wholeTimes({ frame: () => rig.frame().slice(rig.frame().indexOf("words_0110")) })
    expect(rig.frame()).toContain(" QUEUED ")
    expect(rig.frame()).toContain(" INBOX ")
    expect(counted()).toBe(sent.length)
    status(rig, { type: "idle", paused: { at: created, mode: "soft", state: "paused", source: { kind: "tui" } } })
    await rig.until("the held prompts", () => rig.frame().includes(" PAUSED "))
    await settled(rig, "words_0119")
    expect(counted()).toBe(sent.length)
    for (const id of sent) expect(count(rig, id)).toBe(1)
  })
})

test.each([
  [config, "▣  second/model · high · 12:00:00 · 2023-11-16 · @mini · msg_linked · resubmitted"],
  [{ ...config, footer: { ...everything, agent: "none", variant: "none", time: "none", machine: "none" } }, "second/model · msg_linked · resubmitted"],
  [{ ...config, footer: { agent: "none", model: "none", variant: "none", time: "none" } }, "resubmitted"],
  [{ datetime_format, footer: { agent: "user", model: "user" } }, "▣  Build · Second model · high · 12:00:00 · 2023-11-16 · resubmitted"],
  [{ datetime_format }, "Build · second/model · high · 12:00:00 · 2023-11-16 · resubmitted"],
] as const)("a resubmission follows footer, and keeps its old line where it is unset: %o", async (config, expected) => {
  const providers = [{ id: "second", name: "Second", models: [{ id: "model", name: "Second model", release_date: "2023-01-01" }] }]
  await withApp({ width: 140, choices: true, providers, config }, async (rig) => {
    await rig.ready("second answer")
    const model = { providerID: "second", modelID: "model", variant: "high" }
    rig.emit({ id: "evt_linked", type: "message.updated", properties: { sessionID, info: user("msg_linked", { model, machine: "mini", resubmittedFrom: "msg_0003" }) } })
    const line = () => rig.frame().split("\n").find((row) => row.includes("resubmitted"))?.trim()
    await rig.until("the line", () => line() !== undefined)
    expect(line()).toBe(expected)
  })
})

test("a resubmission that ran on another model says so where footer.model is set", async () => {
  await withApp({ width: 160, choices: true, config }, async (rig) => {
    await rig.ready("second answer")
    rig.emit({ id: "evt_linked", type: "message.updated", properties: { sessionID, info: user("msg_linked", { resubmittedFrom: "msg_0003" }) } })
    step(rig, "msg_zanswer", "msg_linked", 20, { effectiveModelID: "model" })
    await rig.until("both", () => rig.frame().includes("test/other · high → "))
    expect(rig.frame().replace(/\s+/g, " ")).toContain("▣ Build · test/other · high → Build · test/model · 12:00:00 · 2023-11-16 · turn started 12:00:20 after 20.0s · msg_linked · resubmitted")
  })
})

test.each([
  ["max", "max · resubmitted"],
  [undefined, "resubmitted"],
] as const)("a variant-only resubmission shows the reading step's variant %s", async (variant, expected) => {
  await withApp({ width: 120, choices: true, config: { footer: { agent: false, model: false, variant: "user", time: false } } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0100", { text: "retry" }, { resubmittedFrom: "msg_0003" })
    const row = () => rig.frame().split("\n").find((line) => line.includes("resubmitted"))?.trim()
    await rig.until("the requested variant before any step reads it", () => row() === "high · resubmitted")
    step(rig, "msg_0101", "msg_0100", 20, { variant })
    const part = { id: "prt_answer", sessionID, messageID: "msg_0101", type: "text", text: "answer to retry" } as const
    rig.emit({ id: "evt_prt_answer", type: "message.part.updated", properties: { sessionID, time: created, part } })
    await rig.until("the answering step", () => rig.frame().includes(part.text))
    expect(row()).toBe(expected)
  })
})

test("a linked prompt shows when its turn started with only footer.time selected", async () => {
  await withApp({ width: 140, choices: true, config: { datetime_format, footer: { time: "user", duration: false } } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0100", { text: "resubmitted prompt" }, { resubmittedFrom: "msg_0003" })
    step(rig, "msg_0101", "msg_0100", 20, { variant: "high" })
    const part = { id: "prt_answer", sessionID, messageID: "msg_0101", type: "text", text: "answer to the resubmission" } as const
    rig.emit({ id: "evt_prt_answer", type: "message.part.updated", properties: { sessionID, time: created, part } })
    await rig.until("the linked prompt and its answering step", () => rig.frame().includes(" · resubmitted") && rig.frame().includes(part.text))
    const row = rig.frame().split("\n").find((line) => line.includes(" · resubmitted"))
    expect(row).toContain("turn started 12:00:20 · resubmitted")
    expect(row).not.toContain("after 20.0s")
  })
})

test("a prompt shows the provider's recorded model even when the step asked for the same model as the prompt", async () => {
  await withApp({ width: 140, choices: true, config: { footer: { model: "user" }, model_label: "id" } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0100", { text: "effective route prompt" })
    step(rig, "msg_0101", "msg_0100", 20, { effectiveModelID: "model", variant: "high" })
    await rig.until("the prompt", () => footerOf(rig, "effective route prompt").includes("test/other"))
    expect(footerOf(rig, "effective route prompt")).toContain("test/other · high → Build · test/model")
  })
})

const applied = (profile: NextTurnProfile, recordID: string): NextTurnSource => ({
  read: async () => undefined,
  write: async () => { throw new Error("not here") },
  subscribe: () => () => {},
  applied: ({ messageID }) => (messageID === recordID ? { profile, inputID: "msg_0100" } : undefined),
})
const used: NextTurnProfile = { agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "max" }

const swapped: Sent = { agent: "build" }
const meta = "2023-11-16 12:00:00 · @mini · msg_0101"

test.each([
  [{ footer: everything }, used, {}, ["Next turn override used", `▣  Plan · Other · max · ${meta}`]],
  [{ footer: everything, model_label: "name" }, used, {}, ["Next turn override used", `▣  Plan · Other · max · ${meta}`]],
  [config, used, {}, ["Next turn override used", `▣  test/other · max · ${meta}`]],
  [{ footer: { ...everything, agent: "none" }, model_label: "id" }, used, {}, ["Next turn override used", `test/other · max · ${meta}`]],
  [{ footer: { ...everything, model: "none", variant: "none", time: "none", machine: "none" } }, used, {}, ["Next turn override used", "▣  Plan · msg_0101"]],
  [{ footer: { agent: "none", model: "none", variant: "none" } }, used, {}, ["Next turn override used"]],
  // Unset, the profile stays as it was, by ID; with the rest of the footer unset too, so does the whole notice.
  [{ footer: { message_id: "all" } }, used, {}, ["Next turn override used", "Plan · test/other max · msg_0101"]],
  [{ footer: { message_id: "assistant" } }, {}, {}, ["Next turn override used", "Session's agent · session's model"]],
  [{ footer: { message_id: "user" } }, {}, {}, ["Next turn override used", "Session's agent · session's model · msg_0101"]],
  [{ footer: { time: "user" } }, used, {}, ["Next turn override used · 2023-11-16 12:00:00", "Plan · test/other max"]],
  // The record names no model: the notice's own message carries the session's, which is not what it says was used.
  [{ footer: everything }, { agent: "plan" }, {}, ["Next turn override used", `▣  Plan · ${meta}`]],
  [{ footer: everything }, used, swapped, ["Next turn override used", `▣  Plan · Other · max · ${meta}`]],
] as const)("the used override ends in the shared footer, profile first, %o", async (settings, profile, sent, expected) => {
  await withApp({ width: 120, choices: true, nextTurn: applied(profile, "msg_0101"), config: { datetime_format, ...settings } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0101", { text: "used", ignored: true }, { agent: "plan", machine: "mini", model: { providerID: "test", modelID: "model" }, ...sent })
    await rig.until("the notice", () => rig.frame().includes("Next turn override used"))
    const lines = rig.frame().split("\n")
    const top = lines.findIndex((line) => line.includes("Next turn override used"))
    expect(lines.slice(top, top + 2).map((line) => line.replace("┃", "").trim()).filter(Boolean)).toEqual([...expected])
    expect(rig.struck()).toEqual([])
  })
})

test("a used override compares the profile against the actual step for its input, not the notice or the next turn", async () => {
  await withApp({ width: 160, choices: true, nextTurn: applied(used, "msg_0101"), config: { footer: everything, datetime_format, model_label: "id" } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0100", { text: "takes the override" }, { agent: "plan", model: { ...other, variant: "max" } })
    send(rig, "msg_0101", { text: "used", ignored: true }, { agent: "plan", model: { providerID: "test", modelID: "receipt-model" } })
    step(rig, "msg_0102", "msg_0100", 10, { agent: "build", effectiveModelID: "effective", variant: "high" })
    send(rig, "msg_0103", { text: "unrelated next prompt" }, { at: 20 })
    step(rig, "msg_0104", "msg_0103", 30, { agent: "explore", modelID: "unrelated", variant: "low" })
    const row = () => rig.frame().split("\n").find((line) => line.includes("msg_0101"))
    await rig.until("the receipt and the next prompt", () => !!row() && rig.frame().includes("unrelated next prompt"))
    expect(row()).toContain("Plan → Build · test/other → test/effective · max → high")
  })
})

test("a model-only applied override stops showing the override variant when its step is known", async () => {
  await withApp({ width: 120, choices: true, nextTurn: applied(used, "msg_0101"), config: { footer: { model: "user" }, model_label: "id" } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0100", { text: "takes the override" }, { agent: "plan" })
    send(rig, "msg_0101", { text: "used", ignored: true }, { agent: "plan" })
    const row = () => {
      const frame = rig.frame().split("\n")
      const heading = frame.findIndex((line) => line.includes("Next turn override used"))
      return heading < 0 ? undefined : frame[heading + 1]?.replace("┃", "").trim()
    }
    await rig.until("the recorded override before any step reads it", () => row() === "Plan · test/other · max variant")
    step(rig, "msg_0102", "msg_0100", 10, { agent: "plan", effectiveModelID: "model", variant: "high" })
    await rig.until("the actual model in the notice", () => row()?.includes("test/other → test/model") === true)
    expect(row()).toBe("Plan · test/other → test/model")
  })
})

test("the applied override keeps its timestamp on one raw row at 60 columns", async () => {
  const modelName = "Desktop provider's actual LLM"
  const providers = [{ id: "test", name: "Test", models: [{ id: "effective", name: modelName, release_date: "2023-01-01" }] }]
  await withApp({
    width: 60,
    height: 60,
    choices: true,
    providers,
    nextTurn: applied(used, "msg_0101"),
    config: { footer: { agent: false, model: "user", variant: false, time: "user", message_id: "user" }, datetime_format: { date: "YYYY-MM-DD", time: "h:mm A" } },
  }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0100", { text: "takes the override" })
    send(rig, "msg_0101", { text: "used", ignored: true }, { at: 7 * 3600 + 40 * 60 })
    step(rig, "msg_0102", "msg_0100", 30, { effectiveModelID: "effective" })
    const rows = () => {
      const frame = rig.frame().split("\n")
      const top = frame.findIndex((line) => line.includes("Next turn override used"))
      const bottom = frame.findIndex((line, index) => index > top && line.includes("msg_0101"))
      return top >= 0 && bottom > top ? frame.slice(top + 1, bottom + 1).map((line) => line.replace("┃", "").trim()) : []
    }
    await rig.until("the applied footer and its actual model", () => rows().some((row) => row.includes(modelName)))
    let frames = 0
    await rig.until("the next frame after the footer's width is known", () => ++frames === 2)
    expect(rows()).toContain("2023-11-16 7:40 PM · msg_0101")
  })
})

test("footer layout reuses an unchanged result without retaining stale detail attributes", async () => {
  await withApp({ width: 120 }, async (rig) => {
    createRoot((dispose) => {
      try {
        const [detail, setDetail] = createSignal<FooterDetail>({ text: "7:40 PM", fg: rig.theme().text })
        const layout = createFooterLayout(rig.api.renderer, () => ({ square: false, details: [detail()] }), () => 60)
        const initial = layout()
        setDetail({ ...detail() })
        expect(layout()).toBe(initial)

        const changed = { ...detail(), fg: rig.theme().accent, bold: true, asked: "7:00 PM" }
        setDetail(changed)
        expect(layout()?.details).toEqual([changed])
        setDetail({ ...changed, time: "7:40 PM" })
        expect(layout()?.details[0]?.time).toBe("7:40 PM")
      } finally {
        dispose()
      }
    })
  })
})

test("a compaction has its details below the divider, and the continuation's profile stands in one place", async () => {
  const scene = async (config: Parameters<typeof withApp>[0]["config"], check: (rig: Rig) => void, width = 140) =>
    withApp({ width, height: 60, choices: true, config }, async (rig) => {
      await rig.ready("second answer")
      send(rig, "msg_0101", { type: "compaction", auto: true }, { machine: "mini" })
      step(rig, "msg_0102", "msg_0101", 5, { agent: "compaction", effectiveModelID: "model", summary: true })
      send(rig, "msg_0103", { text: "Continue if you have next steps", synthetic: true, metadata: { compaction_continue: true } }, { at: 10 })
      await rig.until("the continuation", () => rig.frame().includes("Continue if you have next steps"))
      check(rig)
    })
  const below = (rig: Rig) => {
    const lines = rig.frame().split("\n")
    return lines[lines.findIndex((line) => line.includes(" Compaction ")) + 1]?.trim()
  }
  await scene(config, (rig) => {
    expect(rig.frame()).toContain("─ Compaction · 2023-11-16 12:00:00 ─")
    expect(below(rig)).toBe("▣  test/model · @mini · msg_0101")
    expect(count(rig, "msg_0101")).toBe(1)
    expect(rig.frame()).toMatch(/automatic · after compaction *\n/)
    expect(footerOf(rig, "Continue if you have next steps")).toBe("▣  test/other · high · 2023-11-16 12:00:10 · msg_0103")
  })
  await scene(config, (rig) => {
    expect(rig.frame()).toContain(" Compaction · 2023-11-16 12:00:00 ")
    expect(below(rig)).toBe("▣  test/model · @mini · msg_0101")
  }, 60)
  await scene({ footer: { agent: "none", model: "none", variant: "none" } }, (rig) => {
    expect(below(rig)).toBe("")
    expect(rig.frame()).toMatch(/automatic · after compaction *\n/)
    expect(rig.frame()).not.toContain("test/other")
  })
  await scene({}, (rig) => {
    expect(below(rig)).toBe("")
    expect(rig.frame()).toContain("automatic · after compaction · Build · Other · high")
  })
})

test("a compaction request that also has a body shows its ID once, in the body's footer where that has it", async () => {
  for (const [message_id, body, divider] of [["all", true, false], ["user", true, false], ["compaction", false, true]] as const)
    await withApp({ width: 120, height: 60, choices: true, config: { ...config, footer: { ...everything, message_id } } }, async (rig) => {
      await rig.ready("second answer")
      send(rig, "msg_0101", { text: "keep the plan" })
      const file = { id: "prt_file", sessionID, messageID: "msg_0101", type: "file", mime: "text/plain", filename: "plan.txt", url: "file:///plan.txt" } as const
      const request = { id: "prt_request", sessionID, messageID: "msg_0101", type: "compaction", auto: false } as const
      for (const part of [file, request])
        rig.emit({ id: `evt_${part.id}`, type: "message.part.updated", properties: { sessionID, time: created, part } })
      await rig.until("the body and the divider", () => rig.frame().includes("plan.txt") && rig.frame().includes(" Compaction "))
      const lines = rig.frame().split("\n")
      const below = lines[lines.findIndex((line) => line.includes(" Compaction ")) + 1]
      expect(footerOf(rig, "keep the plan").includes("msg_0101")).toBe(body)
      expect(below.trim()).toBe(`▣  test/other · high${divider ? " · msg_0101" : ""}`)
      expect(count(rig, "msg_0101")).toBe(1)
    })
})

test("a visible compaction keeps its ID while its prompt body is folded", async () => {
  await withApp({ width: 120, height: 60, config: { ...config, transcript: { show: { prompts: false } } } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0101", { text: "keep the hidden plan" })
    const part = { id: "prt_request", sessionID, messageID: "msg_0101", type: "compaction", auto: false } as const
    rig.emit({ id: "evt_prt_request", type: "message.part.updated", properties: { sessionID, time: created, part } })
    await rig.until("the folded prompt and visible divider", () => rig.frame().includes("▸ Prompt") && rig.frame().includes(" Compaction "))
    expect(rig.frame()).not.toContain("keep the hidden plan")
    const lines = rig.frame().split("\n")
    expect(lines[lines.findIndex((line) => line.includes(" Compaction ")) + 1]).toContain("msg_0101")
    expect(count(rig, "msg_0101")).toBe(1)

    const y = lines.findLastIndex((line) => line.includes("▸ Prompt"))
    await rig.mouse.click(lines[y].indexOf("▸ Prompt") + 2, y, undefined, { delayMs: 0 })
    await rig.until("the body expanded", () => footerOf(rig, "keep the hidden plan").includes("msg_0101"))
    expect(count(rig, "msg_0101")).toBe(1)
  })
})

test("a badge-only prompt keeps its footer space after it is read with actions off", async () => {
  await withApp({ width: 80, config: { message_actions: { prompt_button: false } } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0100", { text: "start work" })
    step(rig, "msg_0101", "msg_0100", 1, { running: true })
    status(rig, { type: "busy" })
    send(rig, "msg_0102", { text: "badge only prompt" }, { at: 10 })
    await rig.until("the queue badge", () => footerOf(rig, "badge only prompt") === "QUEUED")
    const queued = await settled(rig, "badge only prompt")
    step(rig, "msg_0101", "msg_0100", 1, { variant: "high" })
    step(rig, "msg_0103", "msg_0102", 20, { variant: "high" })
    await rig.until("the badge removed", () => footerOf(rig, "badge only prompt") === "")
    expect(await settled(rig, "badge only prompt")).toBe(queued)
  })
})

test("changing one queue row and streaming landmark text do not remeasure the other 199 footers", async () => {
  await withApp({ width: 100, height: 1300, config: { datetime_format, footer: { time: "important", message_id: "user" }, transcript: { max_messages: 300 } } }, async (rig) => {
    await rig.ready("second answer")
    send(rig, "msg_0100", { text: "start work" })
    step(rig, "msg_0101", "msg_0100", 1, { running: true })
    status(rig, { type: "busy" })
    const measure = TextBufferView.prototype.measureForDimensions
    const measured = new Set<string>()
    const observe = spyOn(TextBufferView.prototype, "measureForDimensions").mockImplementation(function (this: TextBufferView, width, height) {
      const id = this.getPlainText().match(/\bmsg_queue_\d{3}\b/)?.[0]
      if (id) measured.add(id)
      return measure.call(this, width, height)
    })
    try {
      const ids = Array.from({ length: 200 }, (_, index) => `msg_queue_${index.toString().padStart(3, "0")}`)
      for (const id of ids) send(rig, id, { text: "waiting for work" }, { at: 10 })
      await rig.until("the last queued footer", () => rig.frame().includes("msg_queue_199"))
      expect(measured.size).toBe(200)
      measured.clear()

      send(rig, "msg_queue_199", delivered("call: vibeterm_prompt_session\nwake: never", "waiting in inbox"), { at: 10 })
      await rig.until("the changed queue badge", () => footerOf(rig, "waiting in inbox").startsWith("INBOX"))
      expect([...measured]).toEqual(["msg_queue_199"])
      measured.clear()

      const part = { id: "prt_stream", sessionID, messageID: "msg_0101", type: "text", text: "streamed landmark text" } as const
      rig.emit({ id: "evt_stream", type: "message.part.updated", properties: { sessionID, time: created, part } })
      await rig.until("the streamed text taken into the landmark set", () => rig.frame().includes(part.text))
      expect([...measured]).toEqual([])
    } finally {
      observe.mockRestore()
    }
  })
})

test("Older chat names what a prompt was sent with, and a used override as its record has it", async () => {
  // Older chat opens a message by its ID, wherever in the unloaded history it is.
  const olderID = "msg_29d1b9880001xLN1sjyVhsLXAy"
  const older = (expected: string[], sent: Sent, nextTurn?: NextTurnSource) => {
    const record = { info: user(olderID, sent), parts: [{ id: "prt_older", sessionID, messageID: olderID, type: "text", text: "older words" }] }
    return withApp({
      width: 120,
      choices: true,
      nextTurn,
      config: { ...config, transcript: { max_messages: 2 } },
      unread: [record],
      history: (url, messages) =>
        json(url.searchParams.get("order") === "asc" ? messages.slice(0, 1) : messages.slice(-2), { headers: { "x-total-count": "900" } }),
    }, async (rig) => {
      await rig.until("the recent answer", () => rig.api.prompt.snapshot().focused && rig.frame().includes("second answer"))
      await rig.press("\x06")
      await rig.until("Find", () => rig.filterFocused() && rig.frame().includes("Find in chat"))
      await rig.press(olderID)
      await rig.until("the match", () => rig.frame().includes("1 match so far"))
      await rig.press(ENTER)
      await rig.until("the older chat", () => rig.frame().includes("Older chat · Esc") && expected.every((text) => rig.frame().includes(text)))
    })
  }
  await older(["older words", `▣  test/other · high · 2023-11-16 12:00:00 · @mini · ${olderID}`], { machine: "mini" })
  await older(["Next turn override used", `▣  test/other · max · 2023-11-16 12:00:00 · ${olderID}`], { agent: "plan" }, applied(used, olderID))
})

const words = "Not this one."
const sendWords = async (rig: PromptRig) => {
  await rig.press("\x1b[200~first words\x1b[201~")
  await rig.press("\r")
}
const clear = async (rig: PromptRig) => {
  rig.api.prompt.replace({ ...rig.api.prompt.snapshot(), correlationId: crypto.randomUUID(), text: "" })
  await rig.settle()
}
const isSend = (url: URL, request: Request) => url.pathname.endsWith("/message") && request.method === "POST"

test("a prompt on its way names what is being sent, its time and its ID, in every state", async () => {
  for (const [footer, line] of [
    [everything, /(SUBMITTING|UNCONFIRMED) {2}▣ {2}test\/model · [\d: -]+ · (msg_\w+)/],
    [{ ...everything, agent: "none", model: "none", time: "none" }, /(SUBMITTING|UNCONFIRMED) {2}(msg_\w+)/],
    [{ ...everything, message_id: "none", time: "none" }, /(SUBMITTING|UNCONFIRMED) {2}▣ {2}test\/model *$/m],
    [{ message_id: "none" }, /(SUBMITTING|UNCONFIRMED) *$/m],
  ] as const) {
    const answer = Promise.withResolvers<Response>()
    const sent: string[] = []
    await withPrompt(
      async (rig) => {
        await sendWords(rig)
        const shown = () => line.exec(rig.frame().split("\n").map((row) => row.replace(/┃/g, " ")).join("\n"))
        await wait(() => shown()?.[1] === "SUBMITTING")
        if (footer.message_id === "all") expect(shown()?.at(-1)).toBe(sent[0])
        // What a proxy says leaves the prompt unconfirmed.
        answer.resolve(json({ _tag: "Timeout", message: "Request Timeout" }, { status: 408 }))
        await wait(() => shown()?.[1] === "UNCONFIRMED")
        rig.api.keymap.dispatchCommand("prompt.unconfirmed.restore")
        await wait(() => rig.text() === "first words")
        await clear(rig)
      },
      {
        width: 160,
        height: 40,
        config: { ...config, footer },
        fetch: async (url, request) => {
          if (!isSend(url, request)) return
          sent.push((await request.json()).messageID)
          return answer.promise
        },
      },
    )
  }
})

test("a prompt on its way keeps its time on one row in a narrow terminal", async () => {
  for (const width of [34, 36, 38, 40, 42]) {
    const answer = Promise.withResolvers<Response>()
    await withPrompt(
      async (rig) => {
        await sendWords(rig)
        await wait(() => rig.frame().includes(" SUBMITTING "))
        await rig.settle()
        expect(wholeTimes(rig)).toBe(1)
        answer.resolve(json({ _tag: "Timeout", message: "Request Timeout" }, { status: 408 }))
        await wait(() => rig.frame().includes(" UNCONFIRMED "))
        await rig.settle()
        expect(wholeTimes(rig)).toBe(1)
        rig.api.keymap.dispatchCommand("prompt.unconfirmed.restore")
        await wait(() => rig.text() === "first words")
        await clear(rig)
      },
      {
        width,
        height: 40,
        config: { ...config, datetime_format: { time: "h:mm A" } },
        fetch: async (url, request) => (isSend(url, request) ? answer.promise : undefined),
      },
    )
  }
})

test("a prompt that was not sent names what it was sent with, when and its ID, as footer selects for errors", async () => {
  for (const [footer, line] of [
    [everything, /▣ {2}test\/model · [\d: -]+ · (msg_\w+)/],
    [{ ...everything, agent: "user", message_id: "none" }, /┃ {2}test\/model · [\d:]+ {3}/],
    [{ model: "none", time: "none", message_id: "error" }, /┃ {2}(msg_\w+)/],
    // Unset, the box shows the time alone, as it did.
    [undefined, /┃ {2}[\d:]+ {3}/],
  ] as const) {
    const sent: string[] = []
    await withPrompt(
      async (rig) => {
        await sendWords(rig)
        await wait(() => rig.frame().includes(`Not sent: ${words}`) && line.test(rig.frame()))
        const id = line.exec(rig.frame())?.[1]
        if (footer) expect(id).toBe(footer.message_id === "none" ? undefined : sent[0])
        await clear(rig)
      },
      {
        width: 240,
        height: 40,
        config: { ...config, footer },
        fetch: async (url, request) => {
          if (!isSend(url, request)) return
          sent.push((await request.json()).messageID)
          return json({ name: "PromptAdmissionError", data: { message: words, possiblyAccepted: false } }, { status: 400 })
        },
      },
    )
  }
})
