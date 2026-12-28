import { expect, setDefaultTimeout, test } from "bun:test"
import type { Part, ToolPart } from "@opencode-ai/sdk/v2"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const messageID = "msg_0005"
const ids = (index: number) => ({ id: `prt_${messageID}_${index}`, sessionID, messageID })
const lines = (name: string, count: number) => Array.from({ length: count }, (_, index) => `${name} ${index + 1}`)

type Config = NonNullable<Parameters<typeof withApp>[0]["config"]>

const collapsed: Config = {
  tool_input: { collapse: { bash: 3, generic: 2 } },
  tool_output: { collapse: { bash: 3, generic: 3, write: 3, edit: 3 } },
}
const hidden: Config = {
  tool_input: { collapse: { bash: 0, generic: 0 } },
  tool_output: { collapse: { bash: 0, generic: 0, write: 0, edit: 0 } },
}

function tool(
  index: number,
  name: string,
  input: Record<string, unknown>,
  result: { output?: string; metadata?: Record<string, unknown> },
): ToolPart {
  return {
    ...ids(index),
    type: "tool",
    callID: `call_${index}`,
    tool: name,
    state: {
      status: "completed",
      input,
      output: result.output ?? "",
      title: name,
      metadata: result.metadata ?? {},
      time: { start: created + 12, end: created + 15 },
    },
  }
}

const bash = (index: number, command: string, output: string) =>
  tool(index, "bash", { command }, { output, metadata: { output, exit: 0 } })

const text = (index: number, value: string): Part => ({
  ...ids(index),
  type: "text",
  text: value,
  time: { start: created + 11, end: created + 12 },
})

/** An answer holding `parts` between the lines "Start here." and "End here.", drawn whole. */
async function answer(rig: Rig, parts: (index: number) => Part[], summary = false) {
  await rig.ready("second answer")
  const list = [text(0, "Start here."), ...parts(1)]
  list.push(text(list.length, "End here."))
  const info = (completed: boolean) =>
    rig.emit({
      id: `evt_${messageID}_${completed}`,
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
          summary,
          providerID: "test",
          modelID: "model",
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: completed ? { created: created + 10, completed: created + 20 } : { created: created + 10 },
          ...(completed ? { finish: "stop" } : {}),
        },
      },
    })
  info(false)
  for (const part of list)
    rig.emit({ id: `evt_${part.id}`, type: "message.part.updated", properties: { sessionID, part, time: created } })
  info(true)
  await rig.until("the whole answer", () => rig.frame().includes("Start here.") && rig.frame().includes("End here."))
}

const frame = (rig: Rig) =>
  new Promise<void>((resolve) => {
    rig.api.renderer.once("frame", () => resolve())
    rig.api.renderer.requestRender()
  })

function at(rig: Rig, needle: string) {
  const rows = rig.frame().split("\n")
  const y = rows.findIndex((row) => row.includes(needle))
  if (y === -1) throw new Error(`"${needle}" is not on screen:\n${rig.frame()}`)
  return { x: rows[y].indexOf(needle), y, end: rows[y].indexOf(needle) + needle.length }
}

async function drag(rig: Rig, from: { x: number; y: number }, to: { x: number; y: number }) {
  const copies = rig.copied.length
  await rig.mouse.pressDown(from.x, from.y)
  await frame(rig)
  for (let y = from.y + 1; y < to.y; y++) {
    await rig.mouse.moveTo(from.x, y)
    await frame(rig)
  }
  await rig.mouse.moveTo(to.x, to.y)
  await frame(rig)
  await rig.mouse.release(to.x, to.y)
  await frame(rig)
  return rig.copied.length > copies ? rig.copied.at(-1) : undefined
}

const all = (rig: Rig) => {
  const end = at(rig, "End here.")
  return drag(rig, at(rig, "Start here."), { x: end.end, y: end.y })
}

/** What the screen shows from "Start here." to "End here.", the way a copy lays it out. */
function screen(rig: Rig) {
  const rows = rig
    .frame()
    .split("\n")
    .map((row) => row.replaceAll("┃", " ").replaceAll("[ actions ]", "").replace(/█.*$/, "").trim())
  return rows
    .slice(at(rig, "Start here.").y, at(rig, "End here.").y + 1)
    .filter((row, index, list) => row !== "" || list[index - 1] !== "")
}

const command = ["cd /srv/project", ...lines("echo step", 9)].join("\n")
const output = lines("result", 12).join("\n")

test("a copy as shown is what the screen shows: hidden lines stay out and each hint has its own line", async () => {
  await withApp({ width: 80, height: 60, config: collapsed }, async (rig) => {
    await answer(rig, (index) => [bash(index, command, output)])
    const copied = await all(rig)
    expect(copied?.split("\n")).toEqual(screen(rig))
    expect(copied?.split("\n")).toEqual([
      "Start here.",
      "",
      "$ cd /srv/project",
      "echo step 1",
      "echo step 2",
      "",
      "Click to expand",
      "",
      "result 1",
      "result 2",
      "result 3",
      "…",
      "",
      "Click to expand",
      "",
      "End here.",
    ])
    expect(rig.frame()).toContain("without 16 hidden lines")
  })
})

test("a wrapped command that is cut in the middle of a line copies the rows shown of it", async () => {
  await withApp({ width: 60, height: 60, config: { tool_input: { collapse: { bash: 2 } } } }, async (rig) => {
    const words = lines("word", 40).join(" ")
    await answer(rig, (index) => [bash(index, `echo ${words}`, "done")])
    const copied = (await all(rig))?.split("\n") ?? []
    const shown = screen(rig)
    expect(copied[2].trimEnd()).toBe(`${shown[2]} ${shown[3]}`)
    expect(copied.slice(3)).toEqual(["", "Click to expand", "", "done", "", "End here."])
    expect(rig.frame()).toContain("without 1 hidden line")
  })
})

for (const [name, config] of [
  ["cut", collapsed],
  ["hidden", hidden],
] as const)
  test(`an expanded copy takes ${name} parts in full, as if they were open, and leaves the hints out`, async () => {
    await withApp({ width: 80, height: 100, config: { ...config, copy_mode: "expanded" } }, async (rig) => {
      const filePath = `${directory}/notes.txt`
      const written = lines("written", 8).join("\n")
      const diff = [
        `--- ${filePath}`,
        `+++ ${filePath}`,
        "@@ -1,8 +1,8 @@",
        ...lines("-old", 1),
        ...lines("+new", 1),
        ...lines(" same", 7),
      ].join("\n")
      await answer(rig, (index) => [
        bash(index, command, output),
        tool(index + 1, "plugin_probe", { first: "a\nb", second: "c", third: "d" }, { output: lines("found", 6).join("\n") }),
        tool(index + 2, "write", { filePath, content: written }, { metadata: { diagnostics: {} } }),
        tool(index + 3, "edit", { filePath }, { metadata: { diff, diagnostics: {} } }),
      ])
      expect((await all(rig))?.split("\n")).toEqual([
        "Start here.",
        "",
        ...`$ ${command}`.split("\n"),
        "",
        ...output.split("\n"),
        "",
        "# plugin_probe",
        "",
        "first:",
        "  a",
        "  b",
        "second: c",
        "third: d",
        "",
        ...lines("found", 6),
        "",
        "# Wrote notes.txt",
        "",
        ...written.split("\n"),
        "",
        "← Edit notes.txt",
        "",
        "old 1",
        "new 1",
        ...lines("same", 7),
        "",
        "End here.",
      ])
      expect(rig.frame()).toContain("Copied to clipboard")
      expect(rig.frame()).not.toContain("hidden line")
    })
  })

test("an expanded copy copies a part that is only partly selected as shown, with its hint", async () => {
  await withApp({ width: 80, height: 60, config: { ...collapsed, copy_mode: "expanded" } }, async (rig) => {
    await answer(rig, (index) => [bash(index, command, output)])
    const inside = at(rig, "echo step 1")
    const result = at(rig, "result 2")
    expect(await drag(rig, inside, { x: result.end, y: result.y })).toBe(
      // The command is copied as shown, so its hint stays: it is what says that something is missing.
      ["echo step 1", "echo step 2", "", "Click to expand", "", "result 1", "result 2"].join("\n"),
    )
    expect(rig.frame()).toContain("without 7 hidden lines")
  })
})

test("a part is copied in full once all of what shows of it is selected, from its first character too", async () => {
  await withApp({ width: 80, height: 60, config: { ...collapsed, copy_mode: "expanded" } }, async (rig) => {
    await answer(rig, (index) => [bash(index, command, output)])
    const end = at(rig, "End here.")
    expect(await drag(rig, at(rig, "result 1"), { x: end.end, y: end.y })).toBe(`${output}\n\nEnd here.`)
    // From its second line on it is only partly selected, and from the hint on not at all.
    expect(await drag(rig, at(rig, "result 2"), { x: end.end, y: end.y })).toBe(
      ["result 2", "result 3", "…", "", "Click to expand", "", "End here."].join("\n"),
    )
    const hint = at(rig, "Click to expand")
    const row = at(rig, "echo step 2")
    expect(await drag(rig, hint, { x: hint.end, y: hint.y })).toBe("Click to expand")
    expect(hint.y).toBe(row.y + 2)
  })
})

test("the time beside a hint stays in an expanded copy", async () => {
  const config: Config = { ...collapsed, copy_mode: "expanded", footer: { duration: "tool" } }
  await withApp({ width: 80, height: 60, config }, async (rig) => {
    await answer(rig, (index) => [bash(index, command, output)])
    expect(rig.frame()).toContain("Click to expand · 3ms")
    const copied = await all(rig)
    expect(copied).toContain(`$ ${command}\n\n${output}\n\n3ms\n`)
    expect(copied).not.toContain("Click to expand")
  })
})

test("a collapsed thought copies its header as shown, and its text in an expanded copy", async () => {
  const thought = (index: number): Part => ({
    ...ids(index),
    type: "reasoning",
    text: "**Checking the inbox**\n\nThree letters wait.\nTwo are old.",
    time: { start: created + 10, end: created + 11 },
  })
  await withApp({ width: 80 }, async (rig) => {
    await answer(rig, (index) => [thought(index)])
    expect(await all(rig)).toBe("Start here.\n\n+ Thought: Checking the inbox · 1ms\n\nEnd here.")
    expect(rig.frame()).toContain("without 2 hidden lines")
  })
  await withApp({ width: 80, config: { copy_mode: "expanded" } }, async (rig) => {
    await answer(rig, (index) => [thought(index)])
    expect(await all(rig)).toBe(
      "Start here.\n\n- Thought: Checking the inbox · 1ms\n\nThree letters wait.\nTwo are old.\n\nEnd here.",
    )
  })
})

test("an entry the chat filter keeps to one line copies that line as shown, and its text in an expanded copy", async () => {
  const show = { transcript: { show: { tools: false, file_actions: false } } }
  await withApp({ width: 80, height: 60, config: { ...collapsed, ...show } }, async (rig) => {
    await answer(rig, (index) => [bash(index, command, "done")])
    expect(await all(rig)).toContain("▸ Tool call: bash\n")
    expect(rig.copied.at(-1)).not.toContain("echo step")
  })
  await withApp({ width: 80, height: 60, config: { ...collapsed, ...show, copy_mode: "expanded" } }, async (rig) => {
    await answer(rig, (index) => [bash(index, command, "done")])
    expect(await all(rig)).toContain(`▾ Tool call: bash\n$ ${command}\n`)
  })
})

test("a Vibeterm section copies the fields it shows, and the whole record in an expanded copy", async () => {
  const head = "[vibeterm_metadata]\ncall: vibeterm_prompt_session\n[/vibeterm_metadata]"
  const stored = "[vibeterm_metadata]\ncall: vibeterm_prompt_session\nsent_at_local: 10:00\n[/vibeterm_metadata]"
  const prompt = async (rig: Rig) => {
    await rig.ready("second answer")
    const id = "msg_0006"
    rig.emit({
      id: "evt_user",
      type: "message.updated",
      properties: {
        sessionID,
        info: { id, sessionID, role: "user", agent: "build", model: { providerID: "test", modelID: "model" }, time: { created: created + 30 } },
      },
    })
    rig.emit({
      id: "evt_user_part",
      type: "message.part.updated",
      properties: {
        sessionID,
        time: created,
        part: {
          id: "prt_user",
          sessionID,
          messageID: id,
          type: "text",
          text: `${head}\n\nLook at the inbox.`,
          metadata: {
            vibeterm: {
              schema: 1,
              provenance: {
                block: stored,
                entries: ["call: vibeterm_prompt_session", "sent_at_local: 10:00"].map((line) => {
                  const [key, value] = line.split(/: (.*)/)
                  return { key, value: { kind: "scalar", value } }
                }),
                modelText: `${head}\n\nLook at the inbox.`,
              },
            },
          },
        },
      },
    })
    await rig.until("the section", () => rig.frame().includes("in the full record") && rig.frame().includes("Look at the"))
    return copy(rig)
  }
  const copy = (rig: Rig) => {
    const end = at(rig, "Look at the inbox.")
    return drag(rig, at(rig, "call: vibeterm_prompt_session"), { x: end.end, y: end.y })
  }
  await withApp({ width: 80 }, async (rig) => {
    expect((await prompt(rig))?.split("\n").filter(Boolean)).toEqual([
      "call: vibeterm_prompt_session",
      "▸ 2 fields in the full record · Click to expand",
      "Look at the inbox.",
    ])
  })
  await withApp({ width: 80, config: { copy_mode: "expanded" } }, async (rig) => {
    const closed = (await prompt(rig))?.split("\n").filter(Boolean)
    expect(closed).toEqual(["call: vibeterm_prompt_session", "sent_at_local: 10:00", "Look at the inbox."])
    // Those are the fields a click on the section shows.
    await rig.click("Click to expand")
    await rig.until("the whole record", () => rig.frame().includes("sent_at_local: 10:00"))
    expect((await copy(rig))?.split("\n").filter(Boolean)).toEqual(closed)
    await rig.click("Click to collapse")
    // Kept to one line by Chat visibility, the prompt opens to the short section, so that is what it stands for.
    await untick(rig, "Machine messages")
    const line = rows(rig).findIndex((row) => /▸ Machine prompt/.test(row))
    if (line === -1) throw new Error(`no prompt on one line:\n${rig.frame()}`)
    expect((await drag(rig, { x: rows(rig)[line].indexOf("▸"), y: line }, { x: 70, y: line }))?.split("\n").filter(Boolean).slice(1)).toEqual([
      "call: vibeterm_prompt_session",
      "Look at the inbox.",
    ])
  })
})

/** Unticks an entry of Chat visibility and closes it. */
async function untick(rig: Rig, name: string) {
  rig.api.keymap.dispatchCommand("session.transcript_filter")
  await rig.until("the filter", () => rig.frame().includes(`[x] ${name}`))
  await rig.click(name)
  await rig.until("the entry unticked", () => rig.frame().includes(`[ ] ${name}`))
  rig.api.ui.dialog.clear()
  await rig.until("the filter to close", () => !rig.frame().includes(`[ ] ${name}`))
}

const rows = (rig: Rig) => rig.frame().split("\n")

/** The copy of the last entry on one line, whose label is `label`. */
async function one(rig: Rig, label: string) {
  await rig.until(`"${label}"`, () => rig.frame().includes(`▸ ${label}`))
  const y = rows(rig).findLastIndex((row) => row.includes(`▸ ${label}`))
  const x = rows(rig)[y].indexOf("▸")
  return (await drag(rig, { x, y }, { x: x + label.length + 2, y }))?.split("\n").filter(Boolean)
}

test("an expanded copy takes what opening an entry shows, never what is stored behind it", async () => {
  const config: Config = { ...collapsed, copy_mode: "expanded" }
  const questions = "<!-- vibeterm-questions:begin -->\n- qst_a Which one?\n<!-- vibeterm-questions:end -->"
  await withApp({ width: 80, height: 60, config }, async (rig) => {
    await answer(rig, () => [])
    rig.emit({
      id: "evt_questions",
      type: "message.part.updated",
      properties: { sessionID, time: created, part: text(1, `End here.\n\n${questions}`) },
    })
    await rig.until("the questions", () => rig.frame().includes("1. qst_a Which one?"))
    await untick(rig, "Final answers")
    expect(await one(rig, "Final answer")).toEqual(["▾ Final answer", "End here.", "Questions:", "1. qst_a Which one?"])
  })
  const patch = (name: string, body: string[]) => ({
    relativePath: name,
    filePath: `${directory}/${name}`,
    patch: [`--- ${name}`, `+++ ${name}`, ...body].join("\n"),
  })
  const files = [
    { ...patch("kept.txt", ["@@ -1 +1 @@", "-old", "+new"]), type: "update", deletions: 1 },
    { ...patch("gone.txt", ["@@ -1,2 +0,0 @@", "-withheld 1", "-withheld 2"]), type: "delete", deletions: 2 },
  ]
  await withApp({ width: 80, height: 60, config }, async (rig) => {
    await answer(rig, (index) => [tool(index, "apply_patch", {}, { output: "done", metadata: { files } })])
    await untick(rig, "Tool outputs")
    expect(await one(rig, "Tool output")).toEqual(["▾ Tool output", "kept.txt", "old", "new", "gone.txt", "-2 lines"])
  })
  await withApp({ width: 80, height: 60, config }, async (rig) => {
    const failed = Array.from({ length: 9 }, (_, index) => `failure ${index + 1}`).join("\n")
    await answer(rig, (index) => [tool(index, "execute", {}, { output: failed, metadata: { error: true, toolCalls: [] } })])
    await untick(rig, "Tool outputs")
    const copied = await one(rig, "Tool output")
    expect(copied?.join("\n")).toContain("failure 4")
    expect(copied?.join("\n")).not.toContain("failure 5")
  })
  const show = { transcript: { show: { tools: false, file_actions: false } } }
  await withApp({ width: 80, height: 60, config: { ...config, ...show } }, async (rig) => {
    await answer(rig, (index) => [tool(index, "write", { filePath: `${directory}/never.txt`, content: "never written" }, {})])
    expect(await one(rig, "Tool call: write")).toEqual(["▾ Tool call: write", "Write never.txt"])
  })
})

test("an expanded copy has the todos, questions, subagent and error that opening an entry shows", async () => {
  const kinds = { tools: false, todos: false, questions: false, subagents: false, errors: false }
  const config: Config = { ...collapsed, copy_mode: "expanded", transcript: { show: kinds } }
  const todos = [
    { status: "completed", content: "First", priority: "low" },
    { status: "pending", content: "Second", priority: "low" },
  ]
  const failed = (part: ToolPart, error: string): ToolPart => {
    const time = { start: created + 12, end: created + 15 }
    return { ...part, state: { status: "error", input: part.state.input, error, metadata: { output: "partial" }, time } }
  }
  const cases = [
    { part: tool(1, "todowrite", { todos }, { metadata: { todos } }), label: "Todo update", shown: ["# Todos", "[✓] First", "[ ] Second"] },
    { part: tool(1, "question", { questions: [{ question: "Which one?" }] }, {}), label: "Question call", shown: ["# Questions", "Which one?"] },
    { part: tool(1, "task", { description: "Look around" }, {}), label: "Subagent task", shown: ["General Task — Look around"] },
    { part: failed(bash(1, "make", ""), "It broke."), label: "Tool failed: bash", shown: ["$ make", "It broke."] },
    {
      part: tool(1, "bash", { command: "make" }, { metadata: { output: "", exit: null, background: true, jobId: "bash_one" } }),
      label: "Tool call: bash",
      shown: ["$ make", "Sent to the background  bash_one"],
    },
  ]
  for (const item of cases)
    await withApp({ width: 80, height: 60, config }, async (rig) => {
      await answer(rig, () => [item.part])
      expect(await one(rig, item.label)).toEqual([`▾ ${item.label}`, ...item.shown])
      await rig.click(item.label)
      await rig.until("the entry open", () => item.shown.every((line) => rig.frame().includes(line)))
    })
})

test("the two sides of a diff are one part: with one side partly selected both copy as shown", async () => {
  const config: Config = { ...collapsed, copy_mode: "expanded" }
  await withApp({ width: 200, height: 60, config }, async (rig) => {
    const side = (name: string, sign: string) => lines(name, 9).map((line) => `${sign}${line}`)
    const diff = ["--- a.txt", "+++ a.txt", "@@ -1,9 +1,9 @@", ...side("before", "-"), ...side("after", "+")].join("\n")
    await answer(rig, (index) => [tool(index, "edit", { filePath: `${directory}/a.txt` }, { metadata: { diff, diagnostics: {} } })])
    const left = at(rig, "before 1")
    expect(rows(rig)[left.y]).toContain("after 1")
    // Below the diff and as far right as it goes: a selection takes only what its columns touch.
    const end = { x: at(rig, "after 1").end + 20, y: at(rig, "End here.").y }
    const partly = await drag(rig, { x: left.x + 4, y: left.y }, end)
    expect(partly).toContain("Click to expand")
    expect(partly).toContain("after 3")
    expect(partly).not.toContain("after 4")
    expect(partly).not.toContain("before 4")
    const right = at(rig, "after 1")
    const half = await drag(rig, { x: right.x, y: right.y }, end)
    expect(half).toContain("Click to expand")
    expect(half).not.toContain("after 4")
    const whole = await drag(rig, { x: left.x, y: left.y }, end)
    expect(whole).not.toContain("Click to expand")
    expect(whole).toContain("before 9")
    expect(whole).toContain("after 9")
  })
})

test("the command palette switches the copy mode of this TUI and says which one is on", async () => {
  await withApp({ width: 80, height: 60, config: collapsed }, async (rig) => {
    await answer(rig, (index) => [bash(index, command, output)])
    await rig.palette("copy mode", true)
    expect(rig.frame()).toContain("Switch copy mode (as shown)")
    await rig.press("\r")
    await rig.until("the switch", () => rig.frame().includes("Copying collapsed parts in full until opencode exits"))
    expect(await all(rig)).toContain(`$ ${command}\n\n${output}`)
    await rig.palette("copy mode", true)
    expect(rig.frame()).toContain("Switch copy mode (expanded)")
    await rig.press("\r")
    await rig.until("the switch back", () => rig.frame().includes("Copying what the screen shows until opencode exits"))
    expect(await all(rig)).toContain("Click to expand")
  })
})

test("a drag that begins on a plugin tool's line goes on when the call gets its output", async () => {
  const config: Config = { tool_output: { collapse: { generic: 5 } } }
  await withApp({ width: 80, height: 60, config }, async (rig) => {
    const call = (state: ToolPart["state"]): ToolPart => ({ ...tool(1, "plugin_probe", { key: "value" }, {}), state })
    const time = { start: created + 12, end: created + 15 }
    await answer(rig, () => [call({ status: "running", input: { key: "value" }, time: { start: time.start } })])
    const from = at(rig, "plugin_probe")
    await rig.mouse.pressDown(from.x, from.y)
    await frame(rig)
    await rig.mouse.moveTo(from.x + 5, from.y)
    await frame(rig)
    const done = call({ status: "completed", input: { key: "value" }, output: "found it", title: "", metadata: {}, time })
    rig.emit({ id: "evt_done", type: "message.part.updated", properties: { sessionID, part: done, time: created } })
    await rig.until("the output", () => rig.frame().includes("found it"))
    const to = at(rig, "found it")
    await rig.mouse.moveTo(to.end, to.y)
    await frame(rig)
    await rig.mouse.release(to.end, to.y)
    await frame(rig)
    expect(rig.copied.at(-1)?.split("\n").filter(Boolean)).toEqual(["plugin_probe [key=value]", "found it"])
  })
})

test("a drag upwards goes on through what scrolls by while output arrives", async () => {
  const config: Config = { tool_output: { collapse: { bash: "never" } } }
  await withApp({ width: 80, height: 40, config }, async (rig) => {
    const running = (count: number): ToolPart => ({
      ...bash(1, "make", ""),
      state: { status: "running", input: { command: "make" }, metadata: { output: lines("line", count).join("\n") }, time: { start: created } },
    })
    await answer(rig, () => [running(10)])
    rig.emit({ id: "evt_sixty", type: "message.part.updated", properties: { sessionID, part: running(60), time: created } })
    await rig.until("sixty lines", () => rig.frame().includes("line 60"))
    await frame(rig)
    const from = at(rig, "line 60")
    await rig.mouse.pressDown(from.end - 1, from.y)
    await frame(rig)
    await rig.mouse.moveTo(from.end - 1, from.y - 3)
    await frame(rig)
    rig.emit({ id: "evt_more", type: "message.part.updated", properties: { sessionID, part: running(63), time: created } })
    await rig.until("more output", () => rig.frame().includes("line 63"))
    await frame(rig)
    const to = at(rig, "line 50")
    await rig.mouse.moveTo(to.x, to.y)
    await frame(rig)
    await rig.mouse.release(to.x, to.y)
    await frame(rig)
    expect(rig.copied.at(-1)).toBe(lines("line", 60).slice(49).join("\n"))
  })
})

test("the saved context of a summary copies as its line, and in full in an expanded copy", async () => {
  const saved = "## Commits\n\n### abc one"
  const parts = (index: number) => [text(index, `Goal.\n\n<!-- vibeterm-ledger:begin -->\n${saved}\n<!-- vibeterm-ledger:end -->`)]
  for (const copy_mode of ["shown", "expanded"] as const)
    await withApp({ width: 60, height: 60, config: { copy_mode } }, async (rig) => {
      await answer(rig, parts, true)
      const copied = await all(rig)
      if (copy_mode === "shown") {
        expect(copied).toMatch(/▸ Saved context$/m)
        expect(copied).not.toContain("abc one")
      } else expect(copied).toContain(`▾ Saved context\n${saved}`)
    })
})
