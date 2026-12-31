import { describe, expect, setDefaultTimeout, test } from "bun:test"
import type { Part, ToolPart } from "@opencode-ai/sdk/v2"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { bashExit, delivered } from "../../fixture/bash-exit"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const messageID = "msg_0005"
const ids = (index: number) => ({ id: `prt_${messageID}_${index}`, sessionID, messageID })
const lines = (name: string, count: number) => Array.from({ length: count }, (_, index) => `${name} ${index + 1}`)
const command = ["cd /srv/project", ...lines("echo step", 9)].join("\n")

type Config = NonNullable<Parameters<typeof withApp>[0]["config"]>
const collapsed: Config = {
  tool_input: { collapse: { bash: 2 } },
  tool_output: { collapse: { bash: 2 } },
  footer: { duration: "tool" },
}

function tool(
  index: number,
  name: string,
  input: Record<string, unknown>,
  state: { status?: "running" | "completed" | "error"; output?: string; error?: string; metadata?: Record<string, unknown> },
): ToolPart {
  const metadata = state.metadata ?? {}
  const base = { ...ids(index), type: "tool" as const, callID: `call_${index}`, tool: name }
  const time = { start: created + 12, end: created + 15 }
  if (state.status === "running")
    return { ...base, state: { status: "running", input, title: name, metadata, time: { start: time.start } } }
  if (state.status === "error") return { ...base, state: { status: "error", input, error: state.error ?? "", metadata, time } }
  return { ...base, state: { status: "completed", input, output: state.output ?? "", title: name, metadata, time } }
}

const bash = (index: number, output: string, state: Parameters<typeof tool>[3] = {}, run = command) =>
  tool(index, "bash", { command: run }, { output, metadata: { output }, ...state })

const text = (index: number, value: string): Part => ({
  ...ids(index),
  type: "text",
  text: value,
  time: { start: created + 11, end: created + 12 },
})

function send(rig: Rig, part: Part) {
  rig.emit({ id: `evt_${part.id}`, type: "message.part.updated", properties: { sessionID, part, time: created } })
}

/** A turn still running that holds `parts`. */
async function turn(rig: Rig, parts: Part[], shown: string) {
  await rig.ready("second answer")
  rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
  rig.emit({
    id: `evt_${messageID}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id: messageID,
        sessionID,
        role: "assistant",
        parentID: "msg_0003",
        mode: "build",
        agent: "build",
        providerID: "test",
        modelID: "model",
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: created + 10 },
      },
    },
  })
  for (const part of parts) send(rig, part)
  await rig.until(`"${shown}"`, () => rig.frame().includes(shown))
}

const frame = (rig: Rig) =>
  new Promise<void>((resolve) => {
    rig.api.renderer.once("frame", () => resolve())
    rig.api.renderer.requestRender()
  })

const rows = (rig: Rig) => rig.frame().split("\n").map((row) => row.trimEnd())
const rowOf = (rig: Rig, needle: string) => {
  const y = rows(rig).findIndex((row) => row.includes(needle))
  if (y === -1) throw new Error(`"${needle}" is not on screen:\n${rig.frame()}`)
  return y
}

/** The rows from `first` to `last` with the blank row above and below them, as drawn. */
const drawn = (rig: Rig, first: string, last: string) => rows(rig).slice(rowOf(rig, first) - 2, rowOf(rig, last) + 3)

const click = (rig: Rig, y: number) => rig.mouse.click(8, y, undefined, { delayMs: 0 })

test("a command and its output are one box, and each part opens on its own", async () => {
  await withApp({ width: 60, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [bash(0, lines("result", 5).join("\n")), text(1, "After.")], "After.")
    expect(drawn(rig, "cd /srv", "3ms")).toEqual([
      "",
      "  ┃",
      "  ┃  $ cd /srv/project",
      "  ┃  echo step 1",
      "  ┃",
      "  ┃  Click to expand",
      "  ┃",
      "  ┃  result 1",
      "  ┃  result 2",
      "  ┃  …",
      "  ┃",
      "  ┃  Click to expand · 3ms                     [ actions ]",
      "  ┃",
      "",
    ])
    await click(rig, rowOf(rig, "result 1"))
    await rig.until("the whole output", () => rig.frame().includes("result 5"))
    expect(rig.frame()).not.toContain("echo step 2")
    expect(rig.frame()).toContain("Click to collapse · 3ms")
    await click(rig, rowOf(rig, "echo step 1"))
    await rig.until("the whole command", () => rig.frame().includes("echo step 9"))
  })
})

test("hovering over either part lights up the whole box", async () => {
  await withApp({ width: 60, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [bash(0, lines("result", 5).join("\n")), text(1, "After.")], "After.")
    // Until both hints are drawn, the rows still move under the pointer.
    await rig.until("both hints", () => rig.frame().match(/Click to expand/g)?.length === 2)
    await frame(rig)
    // One word: the command's colors, once there, split its line into several stretches.
    const lit = (row: string) => rig.hasBackground(row.split(" ")[0], row, rig.theme().backgroundMenu)
    expect([lit("echo step 1"), lit("result 1")]).toEqual([false, false])
    await rig.mouse.moveTo(8, rowOf(rig, "result 1"))
    await rig.until("the box lit up", () => lit("echo step 1") && lit("result 1") && lit("[ actions ]"))
  })
})

test("a box with one part filtered out names it where it was, and shows neither when both are", async () => {
  const show = (value: { tools: boolean }): Config => ({ ...collapsed, transcript: { show: { ...value, file_actions: value.tools } } })
  const parts = [bash(0, "done"), text(1, "After.")]
  await withApp({ width: 60, height: 60, config: show({ tools: false }) }, async (rig) => {
    await turn(rig, parts, "After.")
    expect(drawn(rig, "▸ Tool call: bash", "3ms")).toEqual([
      "",
      "  ┃",
      "  ┃  ▸ Tool call: bash",
      "  ┃",
      "  ┃  done",
      "  ┃",
      "  ┃  3ms                                       [ actions ]",
      "  ┃",
      "",
    ])
    await click(rig, rowOf(rig, "▸ Tool call: bash"))
    await rig.until("the command", () => rig.frame().includes("Click to expand"))
    expect(drawn(rig, "▾ Tool call: bash", "3ms")).toEqual([
      "",
      "  ┃",
      "  ┃  ▾ Tool call: bash",
      "  ┃",
      "  ┃  $ cd /srv/project",
      "  ┃  echo step 1",
      "  ┃",
      "  ┃  Click to expand",
      "  ┃",
      "  ┃  done",
      "  ┃",
      "  ┃  3ms                                       [ actions ]",
      "  ┃",
      "",
    ])
  })
  await withApp({ width: 60, height: 60, config: show({ tools: true }) }, async (rig) => {
    await turn(rig, parts, "After.")
    rig.api.keymap.dispatchCommand("session.transcript_filter")
    await rig.until("the filter", () => rig.frame().includes("[x] Tool outputs"))
    await rig.click("Tool outputs")
    await rig.until("the output unticked", () => rig.frame().includes("[ ] Tool outputs"))
    rig.api.ui.dialog.clear()
    await rig.until("the filter to close", () => !rig.frame().includes("Tool outputs"))
    expect(drawn(rig, "cd /srv", "3ms")).toEqual([
      "",
      "  ┃",
      "  ┃  $ cd /srv/project",
      "  ┃  echo step 1",
      "  ┃",
      "  ┃  Click to expand",
      "  ┃",
      "  ┃  ▸ Tool output",
      "  ┃",
      "  ┃  3ms                                       [ actions ]",
      "  ┃",
      "",
    ])
  })
})

test("a running call offers to expand its cut command and shows its stopwatch below the output", async () => {
  await withApp({ width: 60, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [bash(0, "so far", { status: "running" })], "so far")
    await rig.until("the hint", () => rig.frame().includes("Click to expand"))
    const box = drawn(rig, "cd /srv", "so far").concat(rows(rig).slice(rowOf(rig, "so far") + 3, rowOf(rig, "so far") + 4))
    expect(box.map((row) => row.replace(/[\u2800-\u28ff⋯]/, "*").replace(/\d+[dhms]( \d+[hms])*$/, "TIME"))).toEqual([
      "",
      "  ┃",
      "  ┃  * cd /srv/project",
      "  ┃  echo step 1",
      "  ┃",
      "  ┃  Click to expand",
      "  ┃",
      "  ┃  so far",
      "  ┃",
      "  ┃  TIME",
      "  ┃",
    ])
  })
})

test("a failed call ends with its error, then its time", async () => {
  await withApp({ width: 60, height: 60, config: collapsed }, async (rig) => {
    const failed = bash(0, "", { status: "error", error: "It broke", metadata: { output: "half done" } }, "make")
    await turn(rig, [failed, text(1, "After.")], "After.")
    expect(drawn(rig, "$ make", "3ms")).toEqual([
      "",
      "  ┃",
      "  ┃  $ make",
      "  ┃",
      "  ┃  half done",
      "  ┃",
      "  ┃  It broke",
      "  ┃",
      "  ┃  3ms                                       [ actions ]",
      "  ┃",
      "",
    ])
  })
})

test("a patch over several files is one box with a hint per file, and a plugin tool's line joins its output", async () => {
  const file = (name: string) => ({
    type: "update",
    relativePath: name,
    filePath: `${directory}/${name}`,
    deletions: 1,
    patch: [`--- ${name}`, `+++ ${name}`, "@@ -1,3 +1,3 @@", "-old", "+new", " same 1", " same 2"].join("\n"),
  })
  const config: Config = { footer: { duration: "tool" }, tool_output: { collapse: { apply_patch: 2, generic: 5 } } }
  await withApp({ width: 60, height: 70, config }, async (rig) => {
    const parts = [
      tool(0, "apply_patch", {}, { metadata: { files: [file("a.txt"), file("b.txt")] } }),
      tool(1, "plugin_probe", { key: "value" }, { output: "found it" }),
      text(2, "After."),
    ]
    await turn(rig, parts, "After.")
    const patch = drawn(rig, "Patched a.txt", "3ms")
    expect(patch.slice(1, -1).every((row) => row.startsWith("  ┃"))).toBe(true)
    expect(patch.join("\n").match(/Click to expand/g)).toHaveLength(2)
    expect(patch.join("\n").match(/\[ actions \]/g)).toHaveLength(1)
    const probe = rows(rig).slice(rowOf(rig, "plugin_probe") - 2, rowOf(rig, "found it") + 5)
    expect(probe).toEqual([
      "",
      "  ┃",
      "  ┃  ⚙ plugin_probe [key=value]",
      "  ┃",
      "  ┃  found it",
      "  ┃",
      "  ┃  3ms                                       [ actions ]",
      "  ┃",
      "",
    ])
  })
})

// What a running command carries when its owner can move it to the background.
const movable = { foregroundJobID: "job_1" }
const running = (output: string, run = command) => bash(0, output, { status: "running", metadata: { output, ...movable } }, run)
const owner = (moved: string[] = []) => ({
  available: async () => true,
  move: async (target: { jobID: string }) => {
    moved.push(target.jobID)
    return target.jobID
  },
})

test("Send to background stands under a command without output, then at the end of the box, and gives way to the actions", async () => {
  await withApp({ width: 60, height: 60, config: collapsed, bashBackground: owner() }, async (rig) => {
    const button = () => rows(rig)[rowOf(rig, "Send to background")]
    await turn(rig, [running("")], "Send to background")
    expect(button()).toMatch(/^  ┃ +Send to background$/)
    send(rig, running("so far"))
    await rig.until("the output", () => rig.frame().includes("so far"))
    expect(button()).toMatch(/^  ┃  \d+.* +Send to background$/)
    expect(rowOf(rig, "Send to background")).toBe(rowOf(rig, "so far") + 2)
    send(rig, running(lines("result", 5).join("\n")))
    await rig.until("the hint of the output", () => button().includes("Click to expand"))
    send(rig, bash(0, lines("result", 5).join("\n")))
    await rig.until("the actions", () => rows(rig).some((row) => /Click to expand · 3ms +\[ actions \]/.test(row)))
    expect(rig.frame()).not.toContain("Send to background")
  })
})

test("on a narrow row the time gives way first, then the stopwatch, never the hint or the button", async () => {
  const config: Config = { ...collapsed, footer: { time: "tool", duration: "tool" }, datetime_format: { date: "[on] D", time: "HH:mm:ss" } }
  const seen: string[] = []
  for (const width of [100, 60, 47])
    await withApp({ width, height: 60, config, bashBackground: owner() }, async (rig) => {
      await turn(rig, [running(lines("result", 5).join("\n"))], "Send to background")
      seen.push(rows(rig)[rowOf(rig, "Send to background")].replace(/on \d+ \d+:\d+:\d+/, "TIME").replace(/\d+d \d+h/, "STOPWATCH").replace(/ {2,}/g, "  "))
    })
  expect(seen).toEqual([
    "  ┃  Click to expand · TIME · STOPWATCH  Send to background",
    "  ┃  Click to expand · STOPWATCH  Send to background",
    "  ┃  Click to expand  Send to background",
  ])
})

test("a click on Send to background only sends it there and leaves the output beside it closed", async () => {
  const moved: string[] = []
  await withApp({ width: 80, height: 60, config: collapsed, bashBackground: owner(moved) }, async (rig) => {
    await turn(rig, [running(lines("result", 5).join("\n"))], "Send to background")
    // The command has a line of its own for it, which comes last and moves the button.
    await rig.until("the whole box", () => rig.frame().split("Click to expand").length === 3)
    await rig.click("Send to background")
    await rig.until("the move", () => moved.length > 0 && rig.frame().includes("Sending to background..."))
    // A second click, on the button while it is at it, does nothing either.
    await rig.click("Sending to background...")
    await frame(rig)
    expect(moved).toEqual(["job_1"])
    expect(rig.frame()).toContain("Click to expand")
    expect(rig.frame()).not.toContain("result 5")
    expect(rig.frame()).not.toContain("echo step 2")
  })
})

test("Send to background is a button, not text: a copy leaves it out and a drag from it copies and runs nothing", async () => {
  const moved: string[] = []
  await withApp({ width: 80, height: 60, config: collapsed, bashBackground: owner(moved) }, async (rig) => {
    await turn(rig, [running("so far")], "Send to background")
    // It comes a frame after the button and pushes it down.
    await rig.until("the hint", () => rig.frame().includes("Click to expand"))
    const button = { x: rows(rig)[rowOf(rig, "Send to background")].indexOf("Send"), y: rowOf(rig, "Send to background") }
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await rig.mouse.pressDown(from.x, from.y)
      await frame(rig)
      await rig.mouse.moveTo(to.x, to.y)
      await frame(rig)
      await rig.mouse.release(to.x, to.y)
      await frame(rig)
      return rig.copied.at(-1)
    }
    expect(await drag({ x: 5, y: rowOf(rig, "so far") }, { x: button.x + 18, y: button.y })).not.toContain("background")
    expect(rig.copied.at(-1)).toContain("so far")
    const copies = rig.copied.length
    await drag({ x: button.x + 2, y: button.y }, { x: 5, y: rowOf(rig, "so far") })
    expect(rig.copied).toHaveLength(copies)
    expect(moved).toEqual([])
  })
})

test("a drag from [ actions ] copies nothing, and a click on it opens the actions", async () => {
  await withApp({ width: 80, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [bash(0, "so far")], "so far")
    const row = () => rows(rig).findIndex((line, index) => index > rowOf(rig, "so far") && line.includes("[ actions ]"))
    // The hint comes a frame after the button and pushes it down.
    await rig.until("the hint and the actions", () => rig.frame().includes("Click to expand") && row() !== -1)
    const button = { x: rows(rig)[row()].indexOf("[ actions ]") + 3, y: row() }
    await rig.mouse.pressDown(button.x, button.y)
    await frame(rig)
    await rig.mouse.moveTo(5, rowOf(rig, "so far"))
    await frame(rig)
    await rig.mouse.release(5, rowOf(rig, "so far"))
    await frame(rig)
    expect(rig.copied).toEqual([])
    await rig.actions("so far")
  })
})

test("only a running command registers keys and commands for Send to background", async () => {
  await withApp({ width: 60, height: 60, config: collapsed, bashBackground: owner() }, async (rig) => {
    await turn(rig, [bash(0, "done")], "done")
    const register = rig.api.keymap.registerLayer.bind(rig.api.keymap)
    const layers = { count: 0 }
    rig.api.keymap.registerLayer = (layer) => {
      layers.count++
      return register(layer)
    }
    send(rig, bash(1, "second"))
    send(rig, bash(2, "third"))
    await rig.until("both", () => rig.frame().includes("second") && rig.frame().includes("third"))
    expect(layers.count).toBe(0)
    send(rig, tool(3, "bash", { command: "make" }, { status: "running", metadata: { output: "fourth", ...movable } }))
    await rig.until("the button", () => rig.frame().includes("Send to background"))
    expect(layers.count).toBeGreaterThan(0)
  })
})

test("a file preview opened from a read or a search is in one box with its call", async () => {
  const config: Config = { syntax: { file_output: true }, footer: { duration: "tool" } }
  const read = ["<path>a.txt</path>", "<type>file</type>", "<content>", "1: read line", "</content>"].join("\n")
  await withApp({ width: 60, height: 60, config }, async (rig) => {
    const parts = [
      tool(0, "read", { filePath: `${directory}/a.txt` }, { output: read, metadata: { loaded: [`${directory}/b.md`] } }),
      tool(1, "grep", { pattern: "needle" }, { output: "Found 1 matches\na.txt:\n  Line 1: needle", metadata: { matches: 1 } }),
      text(2, "After."),
    ]
    await turn(rig, parts, "After.")
    const closed = rows(rig).filter((row) => /Read a.txt|Grep|Loaded|match\)/.test(row))
    expect(closed.every((row) => !row.includes("┃"))).toBe(true)
    const grep = rowOf(rig, "Grep")
    await click(rig, rowOf(rig, "Read a.txt"))
    await rig.until("the file", () => rig.frame().includes("read line"))
    expect(drawn(rig, "Read a.txt", "Click to collapse")).toEqual([
      "",
      "  ┃",
      "  ┃  → Read a.txt",
      "  ┃",
      "  ┃  ↳ Loaded b.md",
      "  ┃",
      "  ┃  1: read line",
      "  ┃",
      "  ┃  Click to collapse · 3ms                   [ actions ]",
      "  ┃",
      "",
    ])
    await click(rig, rowOf(rig, "Click to collapse"))
    // The rows below settle one frame after the fold; a click across that frame is released on another row.
    await rig.until("the file folded", () => !rig.frame().includes("read line") && rowOf(rig, "Grep") === grep)
    await click(rig, grep)
    await rig.until("the matches", () => rig.frame().includes("Line 1: needle"))
    const box = drawn(rig, "Grep", "Click to collapse")
    expect(box.slice(1, -1).every((row) => row.startsWith("  ┃"))).toBe(true)
    expect(box.join("\n")).toContain("(1 match)")
    expect(box.at(-3)).toBe("  ┃  Click to collapse · 3ms                   [ actions ]")
  })
})

test("a move that fails says so below the last row", async () => {
  const failing = { ...owner(), move: async () => undefined }
  await withApp({ width: 60, height: 60, config: collapsed, bashBackground: failing }, async (rig) => {
    await turn(rig, [running("so far")], "Send to background")
    // It comes last and moves the button.
    await rig.until("the whole box", () => rig.frame().includes("Click to expand"))
    await rig.click("Send to background")
    await rig.until("the reason", () => rig.frame().includes("Could not move this Bash command to the background."))
    expect(rowOf(rig, "Could not move")).toBe(rowOf(rig, "so far") + 4)
  })
})

const whole: Config = { tool_output: { collapse: { bash: "never" } }, tool_input: { collapse: { bash: 2 } } }
const output = lines("result", 60).join("\n")
const timed: Config = { ...whole, footer: { time: "tool", duration: "tool" } }

for (const [name, config, run] of [
  ["without times", whole, command],
  ["with times", timed, command],
  ["with times and a short command", timed, "make"],
] as const)
  for (const place of ["at the bottom", "in the output", "at the command"] as const)
    test(`a call that finishes ${name} does not move the text of a reader ${place}`, async () => {
      await withApp({ width: 60, height: 40, config, bashBackground: owner() }, async (rig) => {
        await turn(rig, [running(output, run)], "result 60")
        await rig.until("the button", () => rig.frame().includes("Send to background"))
        if (place !== "at the bottom") {
          const target = place === "in the output" ? "result 20" : run.split("\n").at(-1) === run ? run : "echo step 1"
          for (let turns = 0; turns < 40 && !rig.frame().includes(target); turns++) {
            await rig.mouse.scroll(20, 10, "up")
            await frame(rig)
          }
          expect(rig.frame()).toContain(target)
          // The command is measured once it scrolls into view, and the hint that it is cut comes a frame later.
          if (place === "at the command" && run === command) await rig.until("the hint", () => rig.frame().includes("Click to expand"))
        }
        const read = () => rows(rig).flatMap((row, y) => (/result \d+/.test(row) ? [`${y} ${row}`] : []))
        const before = read()
        expect(before.length).toBeGreaterThan(5)
        send(rig, bash(0, output, {}, run))
        await rig.until("the call to finish", () => rig.api.state.part(messageID).some((part) => part.type === "tool" && part.state.status === "completed"))
        await frame(rig)
        await frame(rig)
        expect(read()).toEqual(before)
      })
    })

const jobID = "bash_2bc4715f2001qAx4jV54LGlFbK"
const moved = (index: number, output: string) =>
  bash(index, output, { metadata: { output, exit: null, background: true, jobId: jobID, outputPath: "/tmp/tool_make" } }, "make")
/** Vibeterm's notice that the command is over, or with `pasted` the same text typed by a person. */
function tell(rig: Rig, pasted = false) {
  const own = { id: "prt_msg_0006_0", sessionID, messageID: "msg_0006" }
  rig.emit({
    id: "evt_msg_0006",
    type: "message.updated",
    properties: {
      sessionID,
      info: { id: "msg_0006", sessionID, role: "user", agent: "build", model: { providerID: "test", modelID: "model" }, time: { created: created + 20 } },
    },
  })
  const { metadata, ...text } = delivered(bashExit({ id: jobID, status: "completed", exitCode: 0 }))
  send(rig, { ...text, ...own, ...(pasted ? {} : { metadata }) })
}

/*
 * 2026-12-15: "i clicked send to background in tui, and the output didn't seem to indicate sending to background
 * actually happened. the call output looks like it finished cleanly [...] any id or anything to abort it."
 */
test("a command sent to the background says so in its box, with its ID, a stop button and how it ended", async () => {
  await withApp({ width: 120, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [moved(0, lines("result", 5).join("\n")), text(1, "After.")], "Sent to the background")
    expect(drawn(rig, "$ make", "3ms").map((row) => row.replace(/ {3,}/, "   "))).toEqual([
      "",
      "  ┃",
      "  ┃  $ make",
      "  ┃",
      "  ┃  result 1",
      "  ┃  result 2",
      "  ┃  …",
      "  ┃",
      "  ┃  Click to expand",
      "  ┃",
      `  ┃  Sent to the background  ${jobID}   Stop`,
      "  ┃",
      "  ┃  3ms   [ actions ]",
      "  ┃",
      "",
    ])
    tell(rig)
    await rig.until("the end", () => rig.frame().includes(`${jobID}  completed with exit code 0`))
    expect(rig.frame()).not.toContain(" Stop ")
    // Reverted, the notice is gone from the chat, and what it said with it.
    rig.updated({ messageID: "msg_0006" })
    await rig.until("the button again", () => rig.frame().includes(`${jobID}   Stop`))
  })
})

test("a pasted notice leaves a running command its Stop button", async () => {
  await withApp({ width: 120, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [moved(0, "result"), text(1, "After.")], "Sent to the background")
    tell(rig, true)
    await rig.until("the pasted text", () => rig.frame().includes("vibeterm_bash_exit"))
    expect(rig.frame()).toContain(`${jobID}   Stop`)
  })
})

test("a command that printed nothing yet says so too, and at 60 columns nothing is cut", async () => {
  await withApp({ width: 60, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [moved(0, ""), text(1, "After.")], "Sent to the background")
    expect(drawn(rig, "$ make", "3ms").map((row) => row.replace(/ {4,}/, "   "))).toEqual([
      "",
      "  ┃",
      "  ┃  $ make",
      "  ┃",
      "  ┃  Sent to the background",
      `  ┃  ${jobID}   Stop`,
      "  ┃",
      "  ┃  3ms   [ actions ]",
      "  ┃",
      "",
    ])
  })
})

test("Stop ends only that command, as a person: the agent still gets the exit notice", async () => {
  await withApp({ width: 120, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [moved(0, "result"), text(1, "After.")], "Sent to the background")
    const path = `/experimental/background/${jobID}/cancel`
    const held = rig.gate(path)
    await rig.click("Stop")
    await rig.until("the request", () => rig.frame().includes("Stopping"))
    held.resolve(Response.json(true))
    await rig.until("the answer", () => rig.frame().includes(`${jobID}  stopped`))
    const sent = rig.queries(path)
    expect(sent).toHaveLength(1)
    // With `toolResultForSessionID` the engine takes the stop for the agent's own, and Vibeterm tells it nothing.
    expect(sent[0].has("toolResultForSessionID")).toBe(false)
    // The server stops it only if it is this session's own.
    expect(sent[0].get("requestedBySessionID")).toBe(sessionID)
  })
})

test("a command that is gone already says so, and a stop that failed can be tried again", async () => {
  await withApp({ width: 120, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [moved(0, "result"), text(1, "After.")], "Sent to the background")
    const path = `/experimental/background/${jobID}/cancel`
    const failing = rig.gate(path)
    await rig.click("Stop")
    failing.resolve(Response.json({ name: "UnknownError", data: { message: "broken" } }, { status: 500 }))
    await rig.until("the failure", () => rig.frame().includes("Could not stop it"))
    const gone = rig.gate(path)
    await rig.click(" Stop ")
    gone.resolve(Response.json(false))
    await rig.until("the answer", () => rig.frame().includes(`${jobID}  not running any more`))
  })
})

// A fork copies the call with its ID, and the command goes on belonging to the session it was forked from.
test("a command of another session says so when it is asked to stop", async () => {
  await withApp({ width: 120, height: 60, config: collapsed }, async (rig) => {
    await turn(rig, [moved(0, "result"), text(1, "After.")], "Sent to the background")
    const refused = rig.gate(`/experimental/background/${jobID}/cancel`)
    await rig.click(" Stop ")
    refused.resolve(Response.json({ _tag: "ConflictError", message: "elsewhere" }, { status: 409 }))
    await rig.until("the answer", () => rig.frame().includes(`${jobID}  belongs to another session`))
    expect(rig.frame()).not.toContain(" Stop ")
  })
})

const script = `cat > x.py <<'EOF'\n${Array.from({ length: 30 }, (_, index) => `x${index} = "${"a".repeat(index * 5)}"`).join("\n")}\nEOF\npython3 x.py`
const five: Config = { tool_input: { collapse: { bash: 5 } }, tool_output: { collapse: { bash: 5 } } }
const spinner = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/
/** The command's box from its first row to its hint. */
const preview = (rig: Rig) => {
  const from = rowOf(rig, "cat > x.py")
  const box = rows(rig).slice(from, from + 7)
  expect(box.at(-1)).toContain("Click to expand")
  return box
}

describe.each([80, 200])("a long running command at %i columns", (width) => {
  test.each(["", "so far"])("has the rows it keeps when it ends, output %j", async (output) => {
    await withApp({ width, height: 60, config: five }, async (rig) => {
      await turn(rig, [bash(0, output, { status: "running", metadata: { output } }, script)], "Click to expand")
      const live = preview(rig)
      expect(live[0]).toMatch(spinner)
      send(rig, bash(0, "the end", {}, script))
      await rig.until("the output of the finished call", () => rig.frame().includes("the end"))
      expect(live.map((row) => row.replace(spinner, "$"))).toEqual(preview(rig))
    })
  })

  test("is folded before its first output too", async () => {
    await withApp({ width, height: 60, config: five }, async (rig) => {
      await turn(rig, [tool(0, "bash", { command: script }, { status: "running" })], "cat > x.py")
      await rig.until("the fold", () => rig.frame().includes("Click to expand"))
      expect(preview(rig).slice(0, 5).at(-1)).toContain("x3 =")
      expect(rig.frame()).not.toContain("x4 =")
    })
  })

  test("shows the whole command, as text, while it asks for permission", async () => {
    await withApp({ width, height: 60, config: five }, async (rig) => {
      const call = tool(0, "bash", { command: script }, { status: "running" })
      await turn(rig, [call], "Click to expand")
      rig.emit({
        id: "evt_asked",
        type: "permission.asked",
        properties: { id: "per_1", sessionID, permission: "bash", patterns: ["cat"], metadata: {}, always: [], tool: { messageID, callID: call.callID } },
      })
      await rig.until("the whole command", () => rig.frame().includes("x4 ="))
      rig.emit({ id: "evt_answered", type: "permission.replied", properties: { sessionID, requestID: "per_1", reply: "once" } })
      await rig.until("the fold again", () => rig.frame().includes("Click to expand") && !rig.frame().includes("x4 ="))
    })
  })

  test("shows the whole command while its request waits behind another", async () => {
    await withApp({ width, height: 60, config: five }, async (rig) => {
      const first = tool(0, "bash", { command: "make first" }, { status: "running" })
      const second = tool(1, "bash", { command: script }, { status: "running" })
      await turn(rig, [first, second], "Click to expand")
      const ask = (id: string, call: ToolPart) =>
        rig.emit({
          id: `evt_${id}`,
          type: "permission.asked",
          properties: { id, sessionID, permission: "bash", patterns: ["*"], metadata: {}, always: [], tool: { messageID, callID: call.callID } },
        })
      ask("per_1", first)
      ask("per_2", second)
      // The chat stays at its end, where the last rows of a whole command are.
      await rig.until("the whole second command", () => rig.frame().includes("python3 x.py") && !rig.frame().includes("Click to expand"))
      for (const requestID of ["per_1", "per_2"])
        rig.emit({ id: `evt_${requestID}_reply`, type: "permission.replied", properties: { sessionID, requestID, reply: "once" } })
      await rig.until("the fold again", () => rig.frame().includes("Click to expand") && !rig.frame().includes("python3 x.py"))
    })
  })

  test("keeps its rows when it fails before its first output", async () => {
    await withApp({ width, height: 60, config: five }, async (rig) => {
      await turn(rig, [tool(0, "bash", { command: script }, { status: "running" })], "Click to expand")
      const live = preview(rig)
      send(rig, tool(0, "bash", { command: script }, { status: "error", error: "Tool execution aborted" }))
      await rig.until("the error", () => rig.frame().includes("Tool execution aborted"))
      // The hint's row has [ actions ] once the call has ended.
      expect(preview(rig).slice(0, -1)).toEqual(live.slice(0, -1).map((row) => row.replace(spinner, "$")))
    })
  })

  test("is one line of text again when it was refused", async () => {
    await withApp({ width, height: 60, config: five }, async (rig) => {
      await turn(rig, [tool(0, "bash", { command: script }, { status: "running" })], "Click to expand")
      send(rig, tool(0, "bash", { command: script }, { status: "error", error: "The user rejected permission to use this specific tool call." }))
      await rig.until("the whole command", () => rig.frame().includes("python3 x.py") && !rig.frame().includes("Click to expand"))
    })
  })

  test.each([false, true])("leaves the wheel to the chat, find open: %p", async (find) => {
    await withApp({ width, height: 30, config: five }, async (rig) => {
      const live = (output: string) => bash(1, output, { status: "running", metadata: { output } }, script)
      await turn(rig, [text(0, lines("para", 40).join("\n\n")), live("")], "Click to expand")
      if (find) {
        rig.api.keymap.dispatchCommand("session.find")
        await rig.until("the find bar", () => rig.filterFocused())
      }
      const wheel = async (direction: "up" | "down", times: number) => {
        for (let i = 0; i < times; i++) await rig.mouse.scroll(10, rowOf(rig, "x1 ="), direction)
        await frame(rig)
      }
      // The find bar takes a row, so the chat is one short of its end.
      await wheel("down", 1)
      const at = rowOf(rig, "cat > x.py")
      const box = preview(rig).slice(1)
      await wheel("down", 6)
      expect(rowOf(rig, "cat > x.py")).toBe(at)
      expect(preview(rig).slice(1)).toEqual(box)
      send(rig, live(lines("live", 3).join("\n")))
      await rig.until("the output", () => rig.frame().includes("live 3"))
      const grown = rowOf(rig, "cat > x.py")
      await wheel("down", 3)
      expect(rowOf(rig, "cat > x.py")).toBe(grown)
      await wheel("up", 1)
      expect(rowOf(rig, "cat > x.py")).toBeGreaterThan(grown)
      expect(preview(rig).slice(1)).toEqual(box)
      await wheel("down", 1)
      expect(rowOf(rig, "cat > x.py")).toBe(grown)
    })
  })
})
