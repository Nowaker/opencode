import { expect, test } from "bun:test"
import type { ToolPart } from "@opencode-ai/sdk/v2"
import { TranscriptFilter } from "../../../src/routes/session/transcript-filter"
import { createTranscriptVisibility } from "../../../src/routes/session/transcript-visibility"

const legacy = (values: Record<string, unknown> = {}) =>
  TranscriptFilter.resolve({}, { get: (key, fallback) => values[key] ?? fallback })

function tool(name: string): ToolPart {
  return {
    id: `prt_${name}`, sessionID: "ses_a", messageID: "msg_a", callID: name, type: "tool", tool: name,
    state: { status: "completed", input: {}, output: "", title: "", metadata: {}, time: { start: 1, end: 2 } },
  }
}

test("reopening A after B preserves only A's machine prompt override within the same TUI load", () => {
  const visibility = createTranscriptVisibility()
  const open = (id: string) => visibility.session(id, legacy, () => undefined)

  open("ses_a").toggleKind("machine_prompts")
  expect(open("ses_b").selection().machine_prompts.shown).toBe(true)
  const a = open("ses_a")

  expect(a.selection().machine_prompts.shown).toBe(false)
  expect(a.selection().notices.shown).toBe(true)
  expect(a.selection().question_answers.shown).toBe(true)
  expect(a.selection().forwarded_prompts.shown).toBe(true)
  expect(a.snapshot().fields).toEqual({ machine_prompts: false })
  expect(createTranscriptVisibility().session("ses_a", legacy, () => undefined).selection().machine_prompts.shown).toBe(true)
})

test("generic output formatting stays with its session and never joins a visibility save", () => {
  const visibility = createTranscriptVisibility()
  const open = (id: string) => visibility.session(id, legacy, () => undefined)
  const a = open("ses_a")
  a.patch({ tool_outputs: false })
  const sent = a.snapshot()

  a.setGenericOutputOverride(false)
  expect(open("ses_b").genericOutputOverride()).toBeUndefined()
  expect(open("ses_a").genericOutputOverride()).toBe(false)
  expect(a.snapshot().fields).toEqual({ tool_outputs: false })
  sent.acknowledge({ tool_outputs: false })

  expect(a.genericOutputOverride()).toBe(false)
  expect(a.snapshot().fields).toEqual({})
})

test("returning to All removes only the tool eligibility mask and preserves named policies", () => {
  const visibility = createTranscriptVisibility().session("ses_a", legacy, () => undefined)
  visibility.setSaved({ tools: false, "tools.only.server.query": true, file_actions: false, "file_actions.only.reads": true })
  visibility.patch({ tool_outputs: false, todos: false, tools_mode: "important" })

  const calls = ["todoread", "todowrite", "question", "vibeterm_async_question", "vibeterm_ask_input", "task", "read", "server.query"]
  expect(calls.filter((name) => visibility.toolEligible(tool(name)))).toEqual([
    "todowrite", "question", "vibeterm_async_question", "vibeterm_ask_input",
  ])
  expect(visibility.selection().todos.shown).toBe(false)
  visibility.patch({ tools_mode: "compact" })
  expect(visibility.toolEligible(tool("question"))).toBe(false)
  visibility.patch({ tools_mode: "all" })

  expect(visibility.toolEligible(tool("server.query"))).toBe(true)
  const result = visibility.selection()
  expect(TranscriptFilter.shows(result, { kind: "tools", name: "server.query" })).toBe(true)
  expect(TranscriptFilter.shows(result, { kind: "tools", name: "server.other" })).toBe(false)
  expect(TranscriptFilter.shows(result, { kind: "file_actions", name: "reads" })).toBe(true)
  expect(TranscriptFilter.shows(result, { kind: "file_actions", name: "searches" })).toBe(false)
  expect(result.tool_outputs.shown).toBe(false)
})

test.each([
  [false, "show", "compact"],
  [true, "show", "stream"],
  [true, "hide", "header"],
  [true, "minimal", "header"],
  [true, undefined, "header"],
] as const)("inherits legacy thinking mode with thinking shown=%s and thinking_mode=%s", (shown, oldMode, expected) => {
  const visibility = createTranscriptVisibility().session(
    "ses_a", () => legacy({ transcript_filter: { thinking: { shown } } }), () => oldMode,
  )
  expect(visibility.thinkingMode()).toBe(expected)
})

test("reset inherits saved thinking, then clearing saved fields restores legacy without clearing other edits", () => {
  const visibility = createTranscriptVisibility().session("ses_a", legacy, () => "show")
  visibility.setSaved({ thinking: "compact", notes: false })
  visibility.patch({ thinking: "header", answers: false })
  expect(visibility.thinkingMode()).toBe("header")

  visibility.reset("thinking")
  expect(visibility.thinkingMode()).toBe("compact")
  expect(visibility.selection().thinking.shown).toBe(false)
  visibility.setSaved({})

  expect(visibility.thinkingMode()).toBe("stream")
  expect(visibility.selection().notes.shown).toBe(true)
  expect(visibility.selection().answers.shown).toBe(false)
})

test("save acknowledgement clears sent edits but preserves later fields and same-value re-edits", () => {
  const visibility = createTranscriptVisibility().session("ses_a", legacy, () => undefined)
  visibility.patch({ notes: false, tools_mode: "compact" })
  const sent = visibility.snapshot()
  visibility.patch({ notes: false, tool_outputs: false })

  sent.acknowledge({ notes: false, tools_mode: "compact" })

  expect(sent.fields).toEqual({ notes: false, tools_mode: "compact" })
  expect(visibility.snapshot().fields).toEqual({ notes: false, tool_outputs: false })
  expect(visibility.toolsMode()).toBe("compact")
})

test("toggling Other pins listed names without rewriting an existing explicit choice", () => {
  const visibility = createTranscriptVisibility().session("ses_a", legacy, () => undefined)
  visibility.setSaved({ tools: false, "tools.only.server.query": true })

  visibility.toggleOther({ kind: "tools", pin: ["server.query", "bash"] })

  const group = visibility.selection().tools
  expect(group.other).toBe(true)
  expect(group.only["server.query"]).toBe(true)
  expect(group.only.bash).toBe(false)
  expect(visibility.snapshot().fields).toEqual({ "tools.other": true, "tools.only.bash": false })
})
