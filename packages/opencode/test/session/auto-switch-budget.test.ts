import { expect, test } from "bun:test"
import { jsonSchema, tool } from "ai"
import { AutoSwitchTranscript } from "@/session/auto-switch-transcript"

const request = {
  messages: [{ role: "user", content: "Read the fixture." }],
  system: ["Work in the fixture."],
  tools: { read: tool({ inputSchema: jsonSchema({ type: "object" }) }) },
  model: { api: { npm: "@ai-sdk/anthropic" }, limit: { context: 4_096, output: 4_096 }, capabilities: { toolcall: true } },
  maxOutputTokens: 128,
} satisfies Parameters<typeof AutoSwitchTranscript.checkBudget>[0]

test.each([
  ["large system instructions", { system: ["🧪".repeat(1_600)] }],
  [
    "large tool schema",
    { tools: { read: tool({ inputSchema: jsonSchema({ type: "object", description: "🧪".repeat(1_600) }) }) } },
  ],
  ["output reservation", { maxOutputTokens: 3_050 }],
  ["unknown output reservation", { maxOutputTokens: undefined }],
  ["smaller input limit", { model: { ...request.model, limit: { ...request.model.limit, input: 256 } } }],
] as const)("the context bound includes %s", async (_, override) => {
  expect(await AutoSwitchTranscript.checkBudget({ ...request, ...override })).toEqual({
    kind: "blocked",
    reason: "context-budget",
  })
})

test.each([
  ["previous response", { options: { previousResponseId: "fixture_response" } }, "unsafe-history"],
  ["automatic input truncation", { options: { truncation: "auto" } }, "unsafe-history"],
  ["Anthropic hosted MCP", { options: { mcpServers: [{ type: "url", name: "fixture" }] } }, "hosted-tool"],
  [
    "a model without tool calling",
    { model: { ...request.model, capabilities: { toolcall: false } } },
    "unsupported-tool",
  ],
] as const)("blocks %s before dispatch", async (_, override, reason) => {
  expect(await AutoSwitchTranscript.checkBudget({ ...request, ...override })).toEqual({ kind: "blocked", reason })
})

test("accepts a short text request with a local schema and reserved output", async () => {
  expect(await AutoSwitchTranscript.checkBudget(request)).toEqual({ kind: "fits" })
})

// Bytes per token as measured in real sessions, on the careful side.
test.each([
  ["Claude", "@ai-sdk/anthropic", 128_000, 138_000],
  ["GPT", "@ai-sdk/openai", 255_000, 275_000],
] as const)("counts a history as %s would", async (_, npm, fits, tooLarge) => {
  const model = { ...request.model, api: { npm }, limit: { context: 100_000, output: 10_000 } }
  const check = (size: number) => AutoSwitchTranscript.checkBudget({
    ...request, model, maxOutputTokens: 10_000, messages: [{ role: "user", content: "x".repeat(size) }],
  })
  expect(await check(fits)).toEqual({ kind: "fits" })
  expect(await check(tooLarge)).toEqual({ kind: "blocked", reason: "context-budget" })
})

test("counts an image by what it costs, not by the length of its data", async () => {
  const limit = { context: 12_000, output: 4_096 }
  const image = { type: "image" as const, image: "A".repeat(200_000), mediaType: "image/png" }
  const check = (count: number) => AutoSwitchTranscript.checkBudget({
    ...request, model: { ...request.model, limit }, messages: [{ role: "user", content: Array(count).fill(image) }],
  })
  expect(await check(2)).toEqual({ kind: "fits" })
  expect(await check(3)).toEqual({ kind: "blocked", reason: "context-budget" })
})

test("takes deferred tools and the provider's own search for them, as every request with lazily loaded tools has", async () => {
  const tools = {
    read: { ...request.tools.read, providerOptions: { openai: { deferLoading: true } } },
    tool_search: { type: "provider" as const, id: "openai.tool_search" as const, args: {}, inputSchema: jsonSchema({ type: "object" }) },
  }
  expect(await AutoSwitchTranscript.checkBudget({ ...request, tools })).toEqual({ kind: "fits" })
})

test("counts a picture inside a tool result by what it costs too", async () => {
  const picture = (count: number) => ({
    ...request, model: { ...request.model, limit: { context: 20_000, output: 4_096 } },
    messages: [{ role: "tool" as const, content: [{ type: "tool-result" as const, toolCallId: "call_1", toolName: "read", output: {
      type: "content" as const, value: Array.from({ length: count }, () => ({ type: "media" as const, mediaType: "image/png", data: "A".repeat(900_000) })),
    } }] }],
  })
  expect(await AutoSwitchTranscript.checkBudget(picture(3))).toEqual({ kind: "fits" })
  expect(await AutoSwitchTranscript.checkBudget(picture(5))).toEqual({ kind: "blocked", reason: "context-budget" })
})

test("counts text under a picture's key as text, and a PDF by its bytes", async () => {
  const text = "A".repeat(300_000)
  const messages = [
    { role: "assistant" as const, content: [{ type: "tool-call" as const, toolCallId: "call_1", toolName: "read", input: { data: text, image: text } }] },
    { role: "user" as const, content: [{ type: "file" as const, mediaType: "application/pdf", data: text }] },
  ]
  for (const message of messages) {
    expect(await AutoSwitchTranscript.checkBudget({
      ...request, model: { ...request.model, limit: { context: 60_000, output: 4_096 } }, messages: [message],
    })).toEqual({ kind: "blocked", reason: "context-budget" })
  }
})

test("counts the system text once, wherever the prepared request holds it", async () => {
  const text = "A".repeat(12_000)
  const model = { ...request.model, limit: { context: 10_000, output: 4_096 } }
  const shapes = [
    {},
    { messages: [{ role: "system" as const, content: text }, ...request.messages] },
    { options: { instructions: text } },
  ]
  for (const shape of shapes) {
    expect(await AutoSwitchTranscript.checkBudget({ ...request, ...shape, model, system: [text] })).toEqual({ kind: "fits" })
    expect(await AutoSwitchTranscript.checkBudget({
      ...request, ...shape, model: { ...model, limit: { context: 5_000, output: 4_096 } }, system: [text],
    })).toEqual({ kind: "blocked", reason: "context-budget" })
  }
})

test("counts the name and description of a deferred tool, not its schema", async () => {
  const read = tool({ inputSchema: jsonSchema({ type: "object", description: "A".repeat(40_000) }) })
  expect(await AutoSwitchTranscript.checkBudget({ ...request, tools: { read } })).toEqual({ kind: "blocked", reason: "context-budget" })
  const tools = { read: { ...read, providerOptions: { openai: { deferLoading: true } } } }
  expect(await AutoSwitchTranscript.checkBudget({ ...request, tools })).toEqual({ kind: "fits" })
})
