import { expect, test } from "bun:test"
import { createAnthropic } from "@ai-sdk/anthropic"
import { createOpenAI } from "@ai-sdk/openai"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { generateText } from "ai"
import { AutoSwitchTranscript } from "@/session/auto-switch-transcript"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { ProviderTransform } from "@/provider/transform"
import { ProviderTest } from "../fake/provider"

const claude = {
  providerID: ProviderV2.ID.make("anthropic-meridian"),
  modelID: ModelV2.ID.make("claude-opus-5-5"),
  variant: "max",
}
const gpt = {
  providerID: ProviderV2.ID.make("openai-meridian"),
  modelID: ModelV2.ID.make("gpt-6.2-sol"),
  variant: "xhigh",
}
const target = ProviderTest.model({ id: gpt.modelID, providerID: gpt.providerID })
const claudeTarget = ProviderTest.model({
  id: claude.modelID, providerID: claude.providerID, api: { ...target.api, id: claude.modelID, npm: "@ai-sdk/anthropic" },
})

test("a tail cannot turn a fitting prepared request into a budget refusal", async () => {
  const tail = `[vibeterm] ${"update ".repeat(140)}`
  const base = {
    model: { ...target, limit: { context: 4000, output: 1000, input: 2400 } },
    messages: [{ role: "user" as const, content: "a".repeat(3900) }],
    system: [], tools: {}, maxOutputTokens: 1000, options: {},
  }
  expect(await AutoSwitchTranscript.checkBudget(base)).toEqual({ kind: "fits" })
  expect(await AutoSwitchTranscript.checkBudget({ ...base, messages: [...base.messages, { role: "user", content: tail }] }))
    .toEqual({ kind: "blocked", reason: "context-budget" })
  expect(await AutoSwitchTranscript.keepRequestTail(base, tail)).toBeUndefined()
  expect(await AutoSwitchTranscript.keepRequestTail(base, "[vibeterm] update")).toBe("[vibeterm] update")
  const oversized = { ...base, messages: [{ role: "user" as const, content: "a".repeat(4500) }] }
  expect(await AutoSwitchTranscript.checkBudget(oversized)).toEqual({ kind: "blocked", reason: "context-budget" })
  expect(await AutoSwitchTranscript.keepRequestTail(oversized, tail)).toBeUndefined()
})

/** What a session sends while `model` serves it. */
function sent(messages: SessionV1.WithParts[], model = target) {
  const reason = AutoSwitchTranscript.cannotCross({ messages, model })
  if (reason) throw new Error(`blocked: ${reason}`)
  return MessageV2.toModelMessages(AutoSwitchTranscript.withoutForeignReasoning(messages, model), model)
}
const user = {
  role: "user",
  id: MessageID.make("msg_user"),
  sessionID: SessionID.make("ses_pilot"),
  time: { created: 1 },
  agent: "build",
  model: claude,
} satisfies SessionV1.User
const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
const assistant = {
  ...claude,
  role: "assistant",
  id: MessageID.make("msg_claude"),
  sessionID: user.sessionID,
  parentID: user.id,
  agent: user.agent,
  mode: user.agent,
  path: { cwd: "/fixture", root: "/fixture" },
  time: { created: 2, completed: 3 },
  cost: 0,
  tokens,
  finish: "tool-calls",
} satisfies SessionV1.Assistant

function base(messageID: MessageID, suffix: string) {
  return { id: PartID.make(`prt_${suffix}`), sessionID: user.sessionID, messageID }
}

const question = {
  info: user,
  parts: [{ ...base(user.id, "prompt"), type: "text", text: "Read the fixture and report its contents." }],
} satisfies SessionV1.WithParts
const call = {
  ...base(assistant.id, "read"),
  type: "tool",
  tool: "read",
  callID: "source_toolu_1234",
  state: {
    status: "completed",
    input: { filePath: "/fixture/example.txt" },
    title: "example.txt",
    metadata: {},
    output: "contents of example.txt",
    time: { start: 2, end: 3 },
  },
} satisfies SessionV1.ToolPart
const history = [
  question,
  {
    info: assistant,
    parts: [
      { ...base(assistant.id, "start"), type: "step-start", snapshot: "source_snapshot" },
      {
        ...base(assistant.id, "thinking"),
        type: "reasoning",
        text: "source_private_thinking",
        metadata: { anthropic: { signature: "source_signature" } },
        time: { start: 2, end: 3 },
      },
      {
        ...base(assistant.id, "text"),
        type: "text",
        text: "I'll read the fixture.",
        metadata: { anthropic: { cacheControl: { key: "source_cache" } } },
      },
      call,
    ],
  },
] satisfies SessionV1.WithParts[]

const nextUser = { ...user, id: MessageID.make("msg_next"), time: { created: 6 } }
const nextPrompt = { ...base(nextUser.id, "next"), type: "text", text: "Compare the two results." } as const
const gptAssistant = { ...assistant, ...gpt, id: MessageID.make("msg_gpt"), time: { created: 4, completed: 5 } }
const gptInput = { filePath: "/fixture/next.txt" }
const gptOutput = "contents of next.txt"
const gptStep = {
  info: gptAssistant,
  parts: [
    {
      ...base(gptAssistant.id, "gpt-thinking"),
      type: "reasoning",
      text: "gpt_private_reasoning",
      metadata: { openai: { itemId: "gpt_reasoning_id", reasoningEncryptedContent: "gpt_encrypted" } },
      time: { start: 4, end: 5 },
    },
    {
      ...call,
      ...base(gptAssistant.id, "gpt-read"),
      callID: "gpt_source_call_id",
      metadata: { openai: { itemId: "gpt_item_id" } },
      state: { ...call.state, input: gptInput, output: gptOutput, time: { start: 4, end: 5 } },
    },
  ],
} satisfies SessionV1.WithParts

const failure = (name: string) => ({ name, data: { message: "boom", isRetryable: false } }) as SessionV1.Assistant["error"]

const cut = { ...call, ...base(assistant.id, "cut-call"), callID: "source_toolu_cut", state: {
  status: "error", input: { filePath: "/fixture/slow.txt" }, error: "File not found", time: { start: 2, end: 3 },
} } satisfies SessionV1.ToolPart
const before = [history[0]!, { ...history[1]!, parts: [...history[1]!.parts, cut] }] satisfies SessionV1.WithParts[]
const cleared = { ...gptStep, parts: gptStep.parts.map((part) => part.type !== "tool" ? part :
  { ...part, state: { ...part.state, time: { ...part.state.time, compacted: 9 } } }) } satisfies SessionV1.WithParts

const requests: { direction: string; dialect: "openai" | "anthropic"; messages: SessionV1.WithParts[] }[] = [
  { direction: "from Claude to GPT", dialect: "openai", messages: before },
  { direction: "on GPT after its own tool call", dialect: "openai", messages: [...before, gptStep] },
  { direction: "from GPT to Claude", dialect: "anthropic", messages: [question, gptStep] },
  { direction: "on Claude after its own tool calls", dialect: "anthropic", messages: [...before, gptStep, { info: nextUser, parts: [nextPrompt] }] },
  { direction: "with a cleared result", dialect: "anthropic", messages: [question, cleared] },
]
test.each(requests)("sends each side's steps $direction in a form it takes", async ({ direction, dialect, messages }) => {
  const stored = structuredClone(messages)
  const bodies: { input?: unknown[]; messages?: { content: unknown[] }[] }[] = []
  const fetcher: typeof fetch = Object.assign(
    async (_: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json(
        { error: { message: "Fixture stops after serialization", type: "invalid_request_error" } },
        { status: 400 },
      )
    },
    { preconnect: fetch.preconnect },
  )
  const openai = dialect === "openai"
  const destination = openai ? target : claudeTarget
  const model = openai
    ? createOpenAI({ apiKey: "fixture", fetch: fetcher }).responses(gpt.modelID)
    : createAnthropic({ apiKey: "fixture", fetch: fetcher })(claude.modelID)
  const options = openai ? { store: false, reasoningEffort: gpt.variant } : { thinking: { type: "adaptive" }, effort: claude.variant }
  const prompt = ProviderTransform.message(await sent(messages, destination), destination, options)
  const response = generateText({ model, messages: prompt, maxRetries: 0, providerOptions: { [dialect]: options } })
  await expect(response).rejects.toMatchObject({ statusCode: 400 })
  expect(messages).toEqual(stored)

  const wire = JSON.stringify(bodies[0])
  // Neither side gets the other's reasoning or metadata, and GPT never an ID of a stored item.
  expect(wire).not.toMatch(openai
    ? /source_(?:signature|private|cache|snapshot)|gpt_(?:reasoning_id|item_id)/
    : /gpt_(?:private|encrypted|reasoning_id|item_id)|source_snapshot/)
  const args = JSON.stringify(call.state.input)
  if (openai) {
    const own = [
      { type: "reasoning", encrypted_content: "gpt_encrypted" },
      { type: "function_call", call_id: "gpt_source_call_id", arguments: JSON.stringify(gptInput) },
      { type: "function_call_output", call_id: "gpt_source_call_id", output: gptOutput },
    ]
    expect(bodies[0]?.input).toMatchObject([
      { role: "user", content: [{ text: question.parts[0].text }] },
      { role: "assistant", content: [{ text: "I'll read the fixture." }] },
      { type: "function_call", name: "read", call_id: call.callID, arguments: args },
      { type: "function_call", name: "read", call_id: cut.callID },
      { type: "function_call_output", call_id: call.callID, output: call.state.output },
      { type: "function_call_output", call_id: cut.callID, output: "File not found" },
      ...(messages.includes(gptStep) ? own : []),
    ])
    return
  }
  const foreign = [
    { role: "assistant", content: [{ type: "tool_use", id: "gpt_source_call_id", input: gptInput }] },
    { role: "user", content: [{
      type: "tool_result", tool_use_id: "gpt_source_call_id",
      content: direction === "with a cleared result" ? "[Old tool result content cleared]" : gptOutput,
    }, ...(messages.length > 2 ? [{ text: nextPrompt.text }] : [])] },
  ]
  const own = [
    { role: "assistant", content: [
      { type: "thinking", thinking: "source_private_thinking", signature: "source_signature" },
      { type: "text", text: "I'll read the fixture." },
      { type: "tool_use", id: call.callID, input: call.state.input },
      { type: "tool_use", id: cut.callID },
    ] },
    { role: "user", content: [
      { type: "tool_result", tool_use_id: call.callID, content: call.state.output },
      { type: "tool_result", tool_use_id: cut.callID, content: "File not found", is_error: true },
    ] },
  ]
  expect(bodies[0]?.messages).toMatchObject([
    { role: "user", content: [{ text: question.parts[0].text }] }, ...(messages.length > 2 ? own : []), ...foreign,
  ])
})

test("a finished summary crosses as it is, a failed one is left out", async () => {
  const compaction = { info: { ...user, id: MessageID.make("msg_compact") }, parts: [
    { ...base(MessageID.make("msg_compact"), "compact"), type: "compaction", auto: true } as const,
  ] }
  const summary = (error?: SessionV1.Assistant["error"]) => ({
    info: { ...assistant, id: MessageID.make("msg_summary"), parentID: compaction.info.id, summary: true, finish: "stop", error },
    parts: [{ ...base(MessageID.make("msg_summary"), "summary"), type: "text", text: "Work so far." } as const],
  })
  const next = { info: nextUser, parts: [nextPrompt] }
  const texts = async (messages: SessionV1.WithParts[]) => JSON.stringify((await sent(messages)).map((message) => message.content))
  expect(await texts([compaction, summary(), next])).toContain("Work so far.")
  expect(await texts([question, compaction, summary(failure("APIError")), next])).not.toContain("Work so far.")
})

const file = { ...base(user.id, "file"), type: "file", mime: "image/png", url: "data:image/png;base64,AA==" } as const

test.each([
  ["user media the model cannot take", [{ info: user, parts: [...question.parts, file] }], "unsupported-media"],
  [
    "structured output",
    [{ ...question, info: { ...user, format: { type: "json_schema", schema: {}, retryCount: 2 } } }],
    "unsupported-output",
  ],
] satisfies [string, SessionV1.WithParts[], string][])("blocks %s instead of omitting it", (_, messages, reason) => {
  expect<string | undefined>(AutoSwitchTranscript.cannotCross({ messages, model: target })).toBe(reason)
})

test.each([
  ["hosted", { ...call, metadata: { providerExecuted: true } }, "hosted-tool"],
  ["running", { ...call, state: { status: "running", input: {}, time: { start: 2 } } }, "incomplete-tool"],
  ["pending", { ...call, state: { status: "pending", input: {}, raw: "" } }, "incomplete-tool"],
  ["attached media the model cannot take", { ...call, state: { ...call.state, attachments: [file] } }, "unsupported-media"],
  ["lost input", { ...call, state: { ...call.state, input: { filePath: undefined } } }, "incomplete-tool"],
] satisfies [string, SessionV1.ToolPart, string][])("blocks a %s tool record", (_, part, reason) => {
  const messages = [question, { info: assistant, parts: [part] }]
  expect<string | undefined>(AutoSwitchTranscript.cannotCross({ messages, model: target })).toBe(reason)
})

const seeing = (model: typeof target) => ({ ...model, capabilities: { ...model.capabilities, input: { ...model.capabilities.input, image: true, pdf: true } } })
const photo = { ...file, mime: "image/jpeg", url: "data:image/jpeg;base64,/9j/AAAA" } as const

test.each([target, claudeTarget])("$providerID gets the pictures a person sent and a tool returned", async (model) => {
  const shot = { ...call, state: { ...call.state, attachments: [photo] } }
  const messages = [{ info: user, parts: [...question.parts, photo] }, { info: assistant, parts: [shot] }, { info: nextUser, parts: [nextPrompt] }]
  const [first, , result] = await sent(messages, seeing(model))
  expect(first?.content).toMatchObject([{ type: "text" }, { type: "file", mediaType: "image/jpeg" }])
  expect(result?.content).toMatchObject([{ output: { type: "content", value: [{ type: "text", text: call.state.output }, { mediaType: "image/jpeg" }] } }])
})

test("a search that only loaded tools stays with the provider that ran it, and what it ran itself goes back to it", async () => {
  const search = { ...call, ...base(gptAssistant.id, "search"), tool: "tool_search", callID: "gpt_search", metadata: { providerExecuted: true } }
  const searched = { ...gptStep, parts: [search, ...gptStep.parts] }
  const messages = [...history, searched, { info: nextUser, parts: [nextPrompt] }]
  expect(JSON.stringify(await sent(messages, claudeTarget))).not.toContain("tool_search")
  const web = { ...search, tool: "web_search" }
  const hosted = [...history, { ...gptStep, parts: [web, ...gptStep.parts] }]
  expect(AutoSwitchTranscript.cannotCross({ messages: hosted, model: claudeTarget })).toBe("hosted-tool")
  expect(AutoSwitchTranscript.cannotCross({ messages: hosted, model: target })).toBeUndefined()
})

const failedState = { status: "error", input: call.state.input, time: call.state.time } as const
const aborted = { ...failedState, error: "Tool execution aborted" }

for (const model of [target, claudeTarget]) {
  test.each([
    ["was interrupted", { ...aborted, metadata: { interrupted: true } }, "Tool execution aborted"],
    ["was interrupted after some output", { ...aborted, metadata: { interrupted: true, output: "half of it" } }, "half of it"],
    [
      "may have run", { ...failedState, error: MessageV2.INTERRUPTED_CALL, metadata: { interrupted: true, output: "half of it" } },
      `half of it\n\n${MessageV2.INTERRUPTED_CALL}`,
    ],
    ["lost its input with the stream", { ...aborted, input: {}, metadata: { interrupted: true } }, "Tool execution aborted"],
    ["failed", { ...failedState, error: "File not found" }, "File not found"],
  ] satisfies [string, SessionV1.ToolStateError, string][])(
    `carries a call that ${"%s"} over to ${model.providerID} with what is known of it`,
    async (_, state, value) => {
      const messages = [
        question,
        { info: assistant, parts: [call, { ...call, ...base(assistant.id, "failed"), callID: "source_failed", state }] },
        { info: nextUser, parts: [nextPrompt] },
      ]
      const result = await sent(messages, model)
      expect(result.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user"])
      expect(result[1]?.content).toMatchObject([
        { type: "tool-call", toolCallId: call.callID },
        { type: "tool-call", toolCallId: "source_failed", input: state.input },
      ])
      expect(result[2]?.content).toMatchObject([
        { toolCallId: call.callID, output: { type: "text", value: call.state.output } },
        { toolCallId: "source_failed", output: { type: value.startsWith("half of it") ? "text" : "error-text", value } },
      ])
    },
  )
}

const afterFailure = (error: SessionV1.Assistant["error"], parts: SessionV1.Part[]): SessionV1.WithParts[] =>
  [question, { info: { ...assistant, error }, parts }, { info: nextUser, parts: [nextPrompt] }]
const partial = { ...base(assistant.id, "partial"), type: "text", text: "Partial answer." } as const
const cutReasoning = {
  ...base(assistant.id, "cut"), type: "reasoning", text: "cut off", metadata: {}, time: { start: 2, end: 3 },
} as const

test("only the two providers of a switch leave each other's reasoning out", () => {
  const thought = { id: PartID.make("prt_thought"), sessionID: user.sessionID, messageID: assistant.id, type: "reasoning" as const, text: "why", time: { start: 2, end: 3 } }
  const history: SessionV1.WithParts[] = [{ info: user, parts: [] }, { info: assistant, parts: [thought] }]
  const kept = (providerID: string) =>
    AutoSwitchTranscript.withoutForeignReasoning(history, { ...target, providerID: ProviderV2.ID.make(providerID) })
  expect(kept(gpt.providerID)[1].parts).toEqual([])
  for (const providerID of [claude.providerID, "anthropic-cybersec", "google"]) expect(kept(providerID)).toEqual(history)
})

test("reasoning an ordinary retry cut off does not block a later prompt", async () => {
  const { end: _end, ...time } = cutReasoning.time
  const messages = [
    question, { info: { ...assistant, finish: "stop" }, parts: [{ ...cutReasoning, time }, partial] },
    { info: nextUser, parts: [nextPrompt] },
  ]
  const result = await sent(messages)
  expect(result.map((message) => message.role)).toEqual(["user", "assistant", "user"])
  expect(JSON.stringify(result)).not.toContain("cut off")
})

test("a call that failed several steps back does not block a later prompt", async () => {
  const failed = { ...call, state: { ...failedState, error: "File not found" } }
  const later = { ...assistant, id: MessageID.make("msg_later"), time: { created: 4, completed: 5 } }
  const messages = [
    question,
    { info: assistant, parts: [failed] },
    { info: later, parts: [{ ...call, ...base(later.id, "later"), callID: "source_later" }] },
    { info: { ...later, id: MessageID.make("msg_answer"), finish: "stop" }, parts: [
      { ...base(later.id, "answer"), type: "text", text: "Only the second file exists." } as const,
    ] },
    { info: nextUser, parts: [nextPrompt] },
  ]
  const result = await sent(messages)
  expect(result.map((message) => message.role)).toEqual(["user", "assistant", "tool", "assistant", "tool", "assistant", "user"])
  expect(result[2]?.content).toMatchObject([{ output: { type: "error-text", value: "File not found" } }])
})

test.each([
  ["with its tools, but not its last reasoning, after an error", "APIError", [partial, call, cutReasoning], ["user", "assistant", "tool", "user"]],
  ["without anything when no tool of it ran", "APIError", [partial, cutReasoning], ["user", "user"]],
  ["with its text when it was aborted", "MessageAbortedError", [partial, cutReasoning], ["user", "assistant", "user"]],
] satisfies [string, string, SessionV1.Part[], ("user" | "assistant" | "tool")[]][])("carries a failed step over %s", async (_, name, parts, roles) => {
  const result = await sent(afterFailure(failure(name), parts))
  expect(result.map((message) => message.role)).toEqual(roles)
  expect(JSON.stringify(result)).not.toContain("cut off")
})

test("blocks a failed step that still has a running call", () => {
  const running = { ...call, ...base(assistant.id, "running"), callID: "source_running", state: { status: "running", input: {}, time: { start: 2 } } } as const
  expect(AutoSwitchTranscript.cannotCross({ messages: afterFailure(failure("APIError"), [call, running]), model: target })).toBe("incomplete-tool")
})

test("carries the text of a step that a killed engine left unfinished", async () => {
  const messages: SessionV1.WithParts[] = [
    question,
    {
      info: { ...assistant, time: { created: 2 } },
      parts: [
        { ...base(assistant.id, "partial"), type: "text", text: "Partial answer." },
        { ...base(assistant.id, "next-step"), type: "step-start" },
      ],
    },
    { info: nextUser, parts: [nextPrompt] },
  ]
  expect(await sent(messages, target)).toMatchObject([{ role: "user" }, { role: "assistant", content: [{ text: "Partial answer." }] }, { role: "user" }])
})

test("a Claude pool that never switches by itself misses the other provider's steps too", () => {
  const step = (route: typeof claude, id: string, text: string) => {
    const info = { ...assistant, ...route, id: MessageID.make(id), finish: "stop" } satisfies SessionV1.Assistant
    return { info, parts: [{ ...base(info.id, id), type: "text", text }] } satisfies SessionV1.WithParts
  }
  const secured = { ...claude, providerID: ProviderV2.ID.make("anthropic-cybersec") }
  const away = [question, step(secured, "msg_1", "one"), question, step(gpt, "msg_2", "two"), question]
  const misses = (messages: SessionV1.WithParts[]) =>
    AutoSwitchTranscript.claudeMissesStep(messages, { ...claudeTarget, providerID: secured.providerID })
  expect(misses(away)).toBe(true)
  expect(misses([...away, step(secured, "msg_3", "three"), question])).toBe(false)
})
