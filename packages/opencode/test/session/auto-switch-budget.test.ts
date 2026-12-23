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
    "a deferred tool",
    { tools: { read: { ...request.tools.read, providerOptions: { openai: { deferLoading: true } } } } },
    "hosted-tool",
  ],
  [
    "a hosted tool",
    {
      tools: {
        tool_search: {
          type: "provider",
          id: "openai.tool_search",
          args: {},
          inputSchema: jsonSchema({ type: "object" }),
        },
      },
    },
    "hosted-tool",
  ],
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
  ["Claude", "@ai-sdk/anthropic", 145_000, 155_000],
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
