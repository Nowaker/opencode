import { expect, setDefaultTimeout, test } from "bun:test"
import type { ToolPart } from "@opencode-ai/sdk/v2"
import { TextRenderable, type Renderable } from "@opentui/core"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"
import { SPINNER_FRAMES } from "../../../src/component/spinner"

setDefaultTimeout(60_000)

const config = { footer: { time: "user", duration: "tool", message_id: "none" } } as const
const model = { providerID: "test", modelID: "model" }
const ago = (seconds: number) => Date.now() - seconds * 1000

const busy = (rig: Rig) =>
  rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })

function prompt(rig: Rig, id: string, created: number, body: string) {
  rig.emit({
    id: `evt_${id}`,
    type: "message.updated",
    properties: { sessionID, info: { id, sessionID, role: "user", agent: "build", model, time: { created } } },
  })
  rig.emit({
    id: `evt_part_${id}`,
    type: "message.part.updated",
    properties: { sessionID, time: created, part: { id: `prt_${id}`, sessionID, messageID: id, type: "text", text: body } },
  })
}

function step(rig: Rig, id: string, parentID: string, created: number, summary = false) {
  rig.emit({
    id: `evt_${id}`,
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
        ...model,
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created },
        ...(summary ? { summary } : {}),
      },
    },
  })
}

function call(rig: Rig, messageID: string, tool: string, state: ToolPart["state"]) {
  const id = `prt_${messageID}_${tool}`
  rig.emit({
    id: `evt_${id}_${state.status}`,
    type: "message.part.updated",
    properties: { sessionID, time: Date.now(), part: { id, sessionID, messageID, type: "tool", callID: id, tool, state } },
  })
}

const row = (rig: Rig, text: string) => rig.frame().split("\n").find((line) => line.includes(text)) ?? ""
const spins = (rig: Rig, text: string) => SPINNER_FRAMES.some((frame) => row(rig, text).includes(`${frame} ${text}`))

test("a call to a tool without its own renderer spins until it is finished, in the same place", async () => {
  await withApp({ width: 100, config }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", ago(30), "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", ago(29))
    const input = { query: "needle" }
    const start = ago(20)

    call(rig, "msg_0011", "second_brain_find", { status: "pending", input: {}, raw: "" })
    await rig.until("a spinner while the call is being written", () => spins(rig, "second_brain_find"))

    call(rig, "msg_0011", "second_brain_find", { status: "running", input, time: { start } })
    await rig.until("a spinner while it runs", () => spins(rig, "second_brain_find [query=needle]"))
    expect(row(rig, "second_brain_find")).not.toContain("⚙")
    const column = row(rig, "second_brain_find").indexOf("second_brain_find")
    // The time stays on the call's own row, where it is once the call has finished.
    expect(row(rig, "second_brain_find")).toMatch(/\[query=needle\] · .*\d+s/)

    call(rig, "msg_0011", "second_brain_find", {
      status: "completed", input, output: "found", title: "", metadata: {}, time: { start, end: Date.now() },
    })
    await rig.until("its icon once it is finished", () => row(rig, "second_brain_find").includes("⚙ second_brain_find"))
    expect(spins(rig, "second_brain_find")).toBe(false)
    expect(row(rig, "second_brain_find").indexOf("second_brain_find")).toBe(column)
  })
})

test("a call whose input is shown as a block spins in its title", async () => {
  await withApp({ width: 100, config: { ...config, tool_input: { collapse: { generic: 5 } } } }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", ago(30), "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", ago(29))
    const input = { query: "needle" }
    const start = ago(20)
    call(rig, "msg_0011", "second_brain_find", { status: "running", input, time: { start } })
    await rig.until("a spinner in the title", () => spins(rig, "second_brain_find"))
    call(rig, "msg_0011", "second_brain_find", {
      status: "completed", input, output: "found", title: "", metadata: {}, time: { start, end: Date.now() },
    })
    await rig.until("the plain title", () => row(rig, "second_brain_find").includes("# second_brain_find"))
  })
})

test.each([
  { drawn: "as one line", tool_input: undefined, still: "⚙ second_brain_find" },
  { drawn: "as a block", tool_input: { collapse: { generic: 5 } }, still: "# second_brain_find" },
])("a call drawn $drawn does not spin while it waits for permission, first or behind another request", async ({ tool_input, still }) => {
  await withApp({ width: 100, height: 60, config: { ...config, ...(tool_input ? { tool_input } : {}) } }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", ago(30), "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", ago(29))
    // The engine marks a call as running before it asks.
    call(rig, "msg_0011", "other_tool", { status: "running", input: { key: "value" }, time: { start: ago(20) } })
    call(rig, "msg_0011", "second_brain_find", { status: "running", input: { query: "needle" }, time: { start: ago(20) } })
    await rig.until("both spinners", () => spins(rig, "other_tool") && spins(rig, "second_brain_find"))
    const ask = (requestID: string, tool: string) =>
      rig.emit({
        id: `evt_${requestID}`,
        type: "permission.asked",
        properties: { id: requestID, sessionID, permission: tool, patterns: ["*"], metadata: {}, always: [], tool: { messageID: "msg_0011", callID: `prt_msg_0011_${tool}` } },
      })
    const reply = (requestID: string) =>
      rig.emit({ id: `evt_${requestID}_reply`, type: "permission.replied", properties: { sessionID, requestID, reply: "once" } })
    ask("per_1", "other_tool")
    ask("per_2", "second_brain_find")
    await rig.until("no spinner behind another request", () => row(rig, "second_brain_find").includes(still))
    expect(spins(rig, "other_tool")).toBe(false)
    reply("per_1")
    await rig.until("a spinner on the call that may run", () => spins(rig, "other_tool"))
    expect(row(rig, "second_brain_find")).toContain(still)
    reply("per_2")
    await rig.until("a spinner once it may run too", () => spins(rig, "second_brain_find"))
  })
})

test("a call spins only in the newest step of a busy session: one a killed OpenCode left behind stands still", async () => {
  await withApp({ width: 100, height: 60, config }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", ago(90_000), "start work")
    step(rig, "msg_0011", "msg_0010", ago(89_999))
    const start = ago(89_998)
    call(rig, "msg_0011", "second_brain_find", { status: "running", input: { query: "old" }, time: { start } })
    call(rig, "msg_0011", "bash", { status: "running", input: { command: "make old" }, metadata: { output: "" }, time: { start } })
    call(rig, "msg_0011", "read", { status: "running", input: { filePath: "old.txt" }, time: { start } })
    const still = () =>
      row(rig, "second_brain_find [query=old]").includes("⚙ second_brain_find") && row(rig, "make old").includes("$ make old") && row(rig, "old.txt").includes("→ Read")
    await rig.until("the calls of an idle session, standing still", still)
    // Nor does a stopwatch count on.
    expect(rig.frame()).not.toMatch(/\d+h/)

    prompt(rig, "msg_0012", ago(30), "go on")
    busy(rig)
    step(rig, "msg_0013", "msg_0012", ago(29))
    call(rig, "msg_0013", "second_brain_find", { status: "running", input: { query: "new" }, time: { start: ago(20) } })
    await rig.until("a spinner on the new call", () => spins(rig, "second_brain_find [query=new]"))
    expect(still()).toBe(true)
  })
})

test("a block's title is one text while its call runs and after it", async () => {
  await withApp({ width: 100, config: { ...config, tool_input: { collapse: { generic: 5 } } } }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", ago(30), "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", ago(29))
    const input = { query: "needle" }
    const start = ago(20)
    const titles = (node: Renderable): TextRenderable[] => [
      ...(node instanceof TextRenderable && node.plainText === "# second_brain_find" ? [node] : []),
      ...node.getChildren().flatMap(titles),
    ]
    call(rig, "msg_0011", "second_brain_find", { status: "running", input, time: { start } })
    await rig.until("a spinner in the title", () => spins(rig, "second_brain_find"))
    const running = titles(rig.api.renderer.root)
    expect(running).toHaveLength(1)
    call(rig, "msg_0011", "second_brain_find", { status: "completed", input, output: "found", title: "", metadata: {}, time: { start, end: Date.now() } })
    await rig.until("the plain title", () => row(rig, "second_brain_find").includes("# second_brain_find"))
    expect(titles(rig.api.renderer.root)[0]).toBe(running[0])
  })
})

test.each([100, 50, 44])("what a queued prompt waits for stays on the badge's row, %i columns wide", async (width) => {
  await withApp({ width, height: 60, config }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", ago(90), "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", ago(89))
    call(rig, "msg_0011", "vibeterm_schedule_meridian_restart", { status: "running", input: {}, time: { start: ago(80) } })
    prompt(rig, "msg_0012", ago(72), "and then this")
    await rig.until("what it waits for, as far as it fits", () => row(rig, "QUEUED").includes(" · w"))
    const rows = rig.frame().split("\n")
    const at = rows.findIndex((line) => line.includes("QUEUED"))
    expect(rows[at + 1].replaceAll("┃", "").trim()).toBe("")
    expect(rows[at]).toMatch(width === 100 ? /[AP]M · waits for vibeterm_schedule_meridian_restart, 1m/ : /[AP]M · w[a-z_ ]* +\[ actions \]/)
  })
})

test("a queued prompt names the call it waits for", async () => {
  await withApp({ width: 120, config }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", ago(200), "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", ago(199))
    prompt(rig, "msg_0012", ago(60), "actually, don't dismiss")
    await rig.until("the queued prompt", () => rig.frame().includes(" QUEUED "))
    expect(rig.frame()).not.toContain("waits for")

    call(rig, "msg_0011", "second_brain_find", { status: "running", input: { query: "needle" }, time: { start: ago(72) } })
    await rig.until("the call by name", () => /QUEUED .* · waits for second_brain_find, 1m \d+s +\[ actions/.test(row(rig, " QUEUED ")))
    await rig.evidence("queued-prompt-waits-for-call")

    call(rig, "msg_0011", "bash", { status: "running", input: { command: "sleep 900" }, time: { start: ago(20) } })
    await rig.until("the longest call and how many more", () => /waits for second_brain_find, 1m \d+s \+1 /.test(row(rig, " QUEUED ")))
  })
})

test("a queued prompt names a running subagent and a running compaction", async () => {
  await withApp({ width: 120, config }, async (rig) => {
    await rig.ready("second answer")
    prompt(rig, "msg_0010", ago(200), "start work")
    busy(rig)
    step(rig, "msg_0011", "msg_0010", ago(199))
    prompt(rig, "msg_0012", ago(60), "and another thing")
    call(rig, "msg_0011", "task", {
      status: "running", input: { subagent_type: "explore", description: "look around" }, time: { start: ago(20) },
    })
    await rig.until("the subagent", () => /waits for Explore Task, 2\ds/.test(row(rig, " QUEUED ")))
    step(rig, "msg_0013", "msg_0010", ago(10), true)
    await rig.until("the compaction", () => /waits for compaction, 1\ds/.test(row(rig, " QUEUED ")))
  })
})
