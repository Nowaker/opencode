import { expect, test } from "bun:test"
import type { Message, Part, ToolPart } from "@opencode-ai/sdk/v2"
import { TranscriptFilter } from "../../../src/routes/session/transcript-filter"
import { parseProvenanceBlock } from "../../../src/util/vibeterm-provenance"
import { bashFileAction } from "../../../src/util/file-output"

function store(initial: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
    set: (key: string, value: unknown) => void values.set(key, value),
    values,
  }
}

function tool(
  name: string,
  input: Record<string, unknown> = {},
  status: "completed" | "running" | "error" = "completed",
) {
  const state =
    status === "completed"
      ? { status, input, output: "", title: "", metadata: {}, time: { start: 1, end: 2 } }
      : status === "running"
        ? { status, input, time: { start: 1 } }
        : { status, input, error: "boom", time: { start: 1, end: 2 } }
  return {
    id: `prt_${name}`,
    sessionID: "ses",
    messageID: "msg",
    type: "tool",
    callID: name,
    tool: name,
    state,
  } as ToolPart
}

const user = (id: string) => ({ id, sessionID: "ses", role: "user", time: { created: 1 } }) as Message
const assistant = (id: string, finish: string) =>
  ({ id, sessionID: "ses", role: "assistant", finish, time: { created: 1, completed: 2 } }) as Extract<Message, { role: "assistant" }>
const text = (messageID: string, value: string, extra: Record<string, unknown> = {}) =>
  ({ id: `prt_${messageID}`, sessionID: "ses", messageID, type: "text", text: value, ...extra }) as Part

test("bash commands that only read or search files count as file actions", () => {
  expect(bashFileAction("cat src/a.ts")).toBe("read")
  expect(bashFileAction("sed -n '1,20p' a.ts | head")).toBe("read")
  expect(bashFileAction("cd src && rg -n foo")).toBe("search")
  expect(bashFileAction("git show HEAD:src/a.ts")).toBe("read")
  expect(bashFileAction("git show HEAD")).toBeUndefined()
  expect(bashFileAction("cat a.ts > b.ts")).toBeUndefined()
  expect(bashFileAction("sed -i 's/a/b/' a.ts")).toBeUndefined()
  expect(bashFileAction("bun test")).toBeUndefined()
})

test("tool calls are sorted into their kinds", () => {
  expect(TranscriptFilter.toolEntry(tool("question"))).toEqual({ kind: "questions" })
  expect(TranscriptFilter.toolEntry(tool("todowrite"))).toEqual({ kind: "todos" })
  expect(TranscriptFilter.toolEntry(tool("task"))).toEqual({ kind: "subagents" })
  expect(TranscriptFilter.toolEntry(tool("apply_patch"))).toEqual({ kind: "file_actions", name: "edits" })
  expect(TranscriptFilter.toolEntry(tool("glob"))).toEqual({ kind: "file_actions", name: "searches" })
  expect(TranscriptFilter.toolEntry(tool("bash", { command: "head -5 a.ts" }))).toEqual({
    kind: "file_actions",
    name: "reads",
  })
  expect(TranscriptFilter.toolEntry(tool("bash", { command: "bun test" }))).toEqual({ kind: "tools", name: "bash" })
})

test("everything shows by default, and the old 'Hide tool details' still hides what it hid", () => {
  const all = TranscriptFilter.resolve({}, store())
  expect(TranscriptFilter.filtering(all)).toBe(false)
  const legacy = TranscriptFilter.resolve({}, store({ tool_details_visibility: false }))
  expect(TranscriptFilter.Kinds.filter((kind) => !legacy[kind.key].shown).map((kind) => kind.key)).toEqual([
    "questions",
    "todos",
    "subagents",
    "file_actions",
    "tools",
  ])
})

test("legacy KV shows only the selected tool while retaining running and failed calls", () => {
  const kv = store({ tool_details_visibility: false, transcript_filter: { tools: { only: { bash: true } }, todos: { shown: true } } })
  const selection = TranscriptFilter.resolve({}, kv)
  expect(TranscriptFilter.showsTool(selection, tool("bash", { command: "bun test" }))).toBe(true)
  expect(TranscriptFilter.showsTool(selection, tool("webfetch"))).toBe(false)
  expect(TranscriptFilter.showsTool(selection, tool("webfetch", {}, "running"))).toBe(true)
  expect(TranscriptFilter.showsTool(selection, tool("webfetch", {}, "error"))).toBe(true)
  expect(selection.todos.shown).toBe(true)
  expect(TranscriptFilter.showsTool(selection, tool("constructor"))).toBe(false)
})

test("'Other tools' keeps the listed tools as they were", () => {
  const kv = store({ tool_details_visibility: false, transcript_filter: { tools: { only: { bash: false }, other: true } } })
  const group = TranscriptFilter.resolve({}, kv).tools
  expect(group.other).toBe(true)
  expect(TranscriptFilter.shows(TranscriptFilter.resolve({}, kv), { kind: "tools", name: "bash" })).toBe(false)
  expect(TranscriptFilter.shows(TranscriptFilter.resolve({}, kv), { kind: "tools", name: "skill" })).toBe(true)
})

test("tui.json visibility takes precedence over legacy KV", () => {
  const config = { transcript: { show: { thinking: false, file_actions: ["edits" as const] } } }
  const kv = store({ transcript_filter: { thinking: { shown: true } } })
  expect(TranscriptFilter.resolve(config, kv).thinking.shown).toBe(false)
  expect(TranscriptFilter.resolve({}, kv).thinking.shown).toBe(true)
  const files = TranscriptFilter.resolve(config, kv)
  expect(TranscriptFilter.shows(files, { kind: "file_actions", name: "edits" })).toBe(true)
  expect(TranscriptFilter.shows(files, { kind: "file_actions", name: "reads" })).toBe(false)
})

test.each([
  [{ transcript: { show: { prompts: false } } }, store()],
  [{}, store({ transcript_filter: { prompts: { shown: false } } })],
] as const)("reclassified prompts inherit the legacy prompt visibility", (config, kv) => {
  const selection = TranscriptFilter.resolve(config, kv)
  expect([selection.forwarded_prompts.shown, selection.machine_prompts.shown, selection.question_answers.shown]).toEqual([false, false, false])
})

test("an explicit category keeps its visibility instead of inheriting legacy Prompts", () => {
  const selection = TranscriptFilter.resolve({ transcript: { show: { prompts: false } } }, store({
    transcript_filter: { machine_prompts: { shown: true } },
  }))
  expect(selection.machine_prompts.shown).toBe(true)
})

test("notices are user messages whose text the model never sees", () => {
  expect(TranscriptFilter.userKind([text("m", "hi")])).toBe("prompts")
  expect(TranscriptFilter.userKind([text("m", "for you", { ignored: true })])).toBe("notices")
})

const envelope = (fields: string, body = "Proceed") => `[vibeterm_metadata]\n${fields}\n[/vibeterm_metadata]\n\n---\n\n${body}`

function deliveredText(id: string, body: string, extra: Record<string, unknown> = {}) {
  const block = body.split("\n\n---\n\n", 1)[0]
  const entries = parseProvenanceBlock(block)
  return text(id, body, entries ? { ...extra, metadata: { vibeterm: { schema: 1, provenance: { block, entries, modelText: body } } } } : extra)
}

test.each([
  ["ordinary text", "prompts"],
  [envelope("call: unknown"), "prompts"],
  [envelope("call: vibeterm_send_there"), "forwarded_prompts"],
  [envelope("call: vibeterm_api_queue_prompt"), "forwarded_prompts"],
  [envelope("source: vibeterm restart"), "machine_prompts"],
  [envelope("call: vibeterm_async_question"), "question_answers"],
  [envelope("call: vibeterm_async_question\nanswered_by: ai"), "machine_prompts"],
  [envelope("call: vibeterm_async_question\nobjects:\n- answered_by: ai\n- answered_by: ai"), "machine_prompts"],
  [envelope("call: vibeterm_async_question\nobjects:\n- answered_by: ai\n- question_id: q2"), "question_answers"],
  [envelope("call: vibeterm_api_prompt", envelope("call: vibeterm_schedule_prompt")), "forwarded_prompts"],
] as const)("routes opening delivery %p to %s", (body, kind) => {
  expect(TranscriptFilter.promptKind([deliveredText("m", body)])).toBe(kind)
})

test("a pasted machine envelope without a bound record remains an ordinary prompt", () => {
  expect(TranscriptFilter.promptKind([text("m", envelope("call: vibeterm_schedule_prompt"))])).toBe("prompts")
})

test("an AI answer hidden in the compact envelope is classified from its matching full record", () => {
  const body = envelope("call: vibeterm_async_question")
  const metadata = { vibeterm: { schema: 1, provenance: {
    modelText: body,
    block: "[vibeterm_metadata]\ncall: vibeterm_async_question\nanswered_by: ai\n[/vibeterm_metadata]",
    entries: [
      { key: "call", value: { kind: "scalar", value: "vibeterm_async_question" } },
      { key: "answered_by", value: { kind: "scalar", value: "ai" } },
    ],
  } } }
  expect(TranscriptFilter.promptKind([text("m", body, { metadata })])).toBe("machine_prompts")
  expect(TranscriptFilter.promptKind([text("m", `${body} edited`, { metadata })])).toBe("prompts")
})

test.each([
  ["Unmarked helper brief", "machine_prompts"],
  [envelope("call: vibeterm_async_question"), "question_answers"],
  [envelope("call: vt-paste-terminal"), "forwarded_prompts"],
  [envelope("call: vibeterm_send_there"), "forwarded_prompts"],
  [envelope("call: voice"), "prompts"],
] as const)("structured OMO origin does not override known human delivery: %p -> %s", (body, kind) => {
  const message = { promptOrigin: { client: "oh-my-openagent", version: "1.0.0", purpose: "helper" } } as const
  expect(TranscriptFilter.promptKind([deliveredText("m", body)], message)).toBe(kind)
})

test("reader-only VT delivery is counted in both machine and notice groups; an unmarked notice is only a notice", () => {
  const local = [text("local", "Local notice", { ignored: true })]
  const delivered = [deliveredText("vt", envelope("call: vibeterm_user_message"), { ignored: true })]
  const counts = TranscriptFilter.count([user("local"), user("vt")], (id) => id === "vt" ? delivered : local)
  expect([counts.kinds.machine_prompts, counts.kinds.notices, counts.kinds.prompts]).toEqual([1, 2, 0])
  expect(TranscriptFilter.userKind(delivered)).toBe("notices")
})

test.each([
  ["stop", [], "answers"],
  ["length", [], "answers"],
  ["unknown", [], "notes"],
  ["tool-calls", [], "notes"],
  ["stop", [tool("read")], "notes"],
] as const)("routes prose with finish %s and parts %p to %s", (finish, parts, kind) => {
  expect(TranscriptFilter.proseKind(assistant("m", finish), parts)).toBe(kind)
})

test("only the current busy unfinished message's last open reasoning part is active", () => {
  const complete = assistant("m", "stop")
  const live = { ...complete, finish: undefined, time: { created: 1 } }
  const part = { type: "reasoning", id: "r", messageID: "m", sessionID: "ses", text: "Thinking", time: { start: 1 } } as const
  const activity = { current: true, busy: true, last: true }
  expect(TranscriptFilter.activeReasoning(live, part, activity)).toBe(true)
  expect(TranscriptFilter.activeReasoning(complete, part, activity)).toBe(false)
  expect(TranscriptFilter.activeReasoning({ ...live, finish: "stop" }, part, activity)).toBe(false)
  expect(TranscriptFilter.activeReasoning(live, part, { ...activity, current: false })).toBe(false)
  expect(TranscriptFilter.activeReasoning(live, part, { ...activity, busy: false })).toBe(false)
  expect(TranscriptFilter.activeReasoning(live, part, { ...activity, last: false })).toBe(false)
  expect(TranscriptFilter.activeReasoning(live, { ...part, time: { start: 1, end: 2 } }, activity)).toBe(false)
  // An engine older than the TUI can send an absent field as null.
  for (const time of [null, { start: 1, end: null }])
    expect(TranscriptFilter.activeReasoning(live, { ...part, time } as unknown as Part, activity)).toBe(true)
})

test("stop prose before the last tool counts as a note and prose after it counts as an answer", () => {
  const counts = TranscriptFilter.count([assistant("m", "stop")], () => [
    text("before", "I'll look"), tool("read"), text("after", "It's done"),
  ])
  expect([counts.kinds.notes, counts.kinds.answers]).toEqual([1, 1])
})

test("finish and step marker do not settle trailing prose before completion or later content", () => {
  const completed = assistant("m", "stop")
  const finished = { ...completed, time: { created: 1 } }
  const streaming = { ...finished, finish: undefined }
  const prose = text("m", "Answer")
  if (prose.type !== "text") throw new Error("Expected a text fixture")
  const marker = { id: "marker", sessionID: "ses", messageID: "m", type: "step-finish", reason: "stop", cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } as const
  expect(TranscriptFilter.proseKind(streaming, [prose], prose)).toBeUndefined()
  expect(TranscriptFilter.proseKind(streaming, [prose, marker], prose)).toBeUndefined()
  expect(TranscriptFilter.proseKind(finished, [prose, marker], prose)).toBeUndefined()
  expect(TranscriptFilter.proseKind(finished, [prose, marker, tool("read")], prose)).toBe("notes")
  expect(TranscriptFilter.proseKind(completed, [prose, marker], prose)).toBe("answers")
})

test.each([
  { summary: true },
  { error: { name: "MessageAbortedError", data: { message: "Aborted" } } },
] as const)("a stopped assistant with %p does not count as final prose", (flags) => {
  expect(TranscriptFilter.proseKind({ ...assistant("m", "stop"), ...flags }, [])).toBe("notes")
})

test("specialized display alone does not make a tool important", () => {
  expect(TranscriptFilter.importantTool("todowrite")).toBe(true)
  expect(TranscriptFilter.importantTool("vibeterm_async_question")).toBe(true)
  expect(TranscriptFilter.importantTool("vibeterm_ask_input")).toBe(true)
  expect(TranscriptFilter.importantTool("question")).toBe(true)
  expect(TranscriptFilter.importantTool("todoread")).toBe(false)
  expect(TranscriptFilter.importantTool("task")).toBe(false)
  expect(TranscriptFilter.importantTool("read")).toBe(false)
})

test("native question answers count once from metadata, not from formatted tool output", () => {
  const question = tool("question")
  if (question.state.status !== "completed") throw new Error("Expected a completed question fixture")
  const old = { ...question, state: { ...question.state, output: "User has answered" } }
  const answered = { ...old, state: { ...old.state, metadata: { answers: [["Yes"], []] } } }
  const generic = { ...answered, tool: "bash" }
  const counts = TranscriptFilter.count([assistant("m", "tool-calls")], () => [old, answered, generic])
  expect(TranscriptFilter.questionAnswers(answered)).toEqual([["Yes"], []])
  expect(counts.kinds.question_answers).toBe(1)
  expect(counts.kinds.tool_outputs).toBe(1)
})

test("counting and the all-hidden check", () => {
  const messages = [user("m1"), assistant("m2", "tool-calls"), assistant("m3", "stop")]
  const parts: Record<string, Part[]> = {
    m1: [text("m1", "do it")],
    m2: [text("m2", "looking"), tool("read"), tool("bash", { command: "bun test" }), tool("bash", { command: "ls" })],
    m3: [text("m3", "done")],
  }
  const counts = TranscriptFilter.count(messages, (id) => parts[id] ?? [])
  expect(counts.kinds.prompts).toBe(1)
  expect(counts.kinds.notes).toBe(1)
  expect(counts.kinds.answers).toBe(1)
  expect(counts.files.reads).toBe(1)
  expect(counts.tools).toEqual([{ name: "bash", count: 2 }])
  const kv = store({
    tool_details_visibility: false,
    assistant_metadata_visibility: false,
    transcript_filter: Object.fromEntries(TranscriptFilter.Kinds.map((kind) => [kind.key, { shown: false }])),
  })
  expect(TranscriptFilter.anyShown(messages, (id) => parts[id] ?? [], TranscriptFilter.resolve({}, kv))).toBe(false)
  const visible = TranscriptFilter.resolve({ transcript: { show: { answers: true } } }, kv)
  expect(TranscriptFilter.anyShown(messages, (id) => parts[id] ?? [], visible)).toBe(true)
})
