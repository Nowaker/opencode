import { expect } from "bun:test"
import { NodeServices } from "@effect/platform-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { jsonSchema, tool, type Tool } from "ai"
import { Effect, Exit, Layer, Stream } from "effect"
import { z } from "zod"
import { Provider } from "@/provider/provider"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { LLM } from "@/session/llm"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { SessionTools } from "@/session/tools"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([LLM.node, Provider.node]), [
  [RuntimeFlags.node, RuntimeFlags.layer({ experimentalNativeLlm: false })],
]).pipe(Layer.provideMerge(NodeServices.layer)))

const cases = [
  { name: "replays parallel hosted searches with distinct IDs and identical retry bytes", mode: "parallel", store: false },
  { name: "preserves parent behavior for changed and denied tools", mode: "catalog", store: false },
  { name: "preserves parent behavior for malformed and compacted outputs", mode: "unusable", store: false },
  { name: "preserves parent behavior with store enabled", mode: "stored", store: true },
  { name: "preserves parent behavior on either store setting after switching models", mode: "switch", store: false },
  { name: "preserves parent behavior for missing result IDs", mode: "legacy", store: false },
  { name: "preserves parent behavior for empty and duplicate results", mode: "empty-duplicate", store: false },
  { name: "preserves parent behavior for IDs colliding with call items", mode: "collision", store: false },
  { name: "preserves parent behavior for removed tools and changed schemas", mode: "removed-schema", store: false },
  { name: "preserves the whole parent request when only one pair in a step is certain", mode: "mixed-step", store: false },
  { name: "replays a certain step independently of an uncertain step", mode: "separate-steps", store: false },
  { name: "preserves parent behavior for an open step", mode: "open-step", store: false },
  { name: "preserves parent behavior for an assistant with a retry part", mode: "retry-part", store: false },
  { name: "preserves parent behavior for an assistant with an API error", mode: "api-error", store: false },
  { name: "preserves parent behavior for an aborted assistant", mode: "aborted", store: false },
  { name: "preserves parent behavior for a truncated assistant finish", mode: "truncated", store: false },
] as const

// SHA-256 of the complete localhost request bodies captured with this fixture on 6fcdde15ce.
// No IDs, whitespace, or other fields are removed from fallback requests before comparison.
const parentInline = "e66e87522f2bb46fb0f4aa3858ee68117b2ad1c65b065e1363be7273f1e8b02c"
const parentFallback = {
  catalog: "59207205771bc4b7a492e3ce558f856841c62e19c909e05837f479eafc8321dd",
  unusable: parentInline,
  stored: "e534b09a35ce8a4187183792164e8bc0829e644151a1b80a438ae95ff70fba1e",
  legacy: parentInline,
  "empty-duplicate": parentInline,
  collision: parentInline,
  "removed-schema": "3ed155458be368efa3bb0c518882f585a5462b3cf751d2548eb66a50e47f9476",
  "mixed-step": parentInline,
  "open-step": parentInline,
  "retry-part": parentInline,
  "api-error": parentInline,
  aborted: parentInline,
  truncated: parentInline,
} as const

const replay = Effect.fnUntraced(function* (scenario: (typeof cases)[number]) {
  const requests: string[] = []
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/v1/responses": {
        POST: async (request) => {
          requests.push(await request.text())
          if (scenario.mode === "parallel" && requests.length === 1) {
            return Response.json({ error: { message: "retry fixture" } }, { status: 503, headers: { "Retry-After": "0.01" } })
          }
          if (scenario.mode === "catalog" || scenario.mode === "parallel") return vanishedToolResponse()
          return Response.json({ error: { message: "replay captured" } }, { status: 400 })
        },
      },
    },
  })
  const modelID = ModelV2.ID.make("gpt-5.4")
  const providerID = ProviderV2.ID.make("openai")
  const model: Provider.Model = {
    id: modelID,
    providerID,
    api: { id: modelID, url: new URL("/v1", server.url).href, npm: "@ai-sdk/openai" },
    name: modelID,
    capabilities: {
      temperature: false,
      reasoning: true,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128_000, output: 8_192 },
    status: "active",
    options: {},
    headers: {},
    release_date: "2026-01-01",
  }
  const sessionID = SessionID.make("ses_search_replay")
  const first = MessageID.make("msg_search_first")
  const assistant = MessageID.make("msg_search_assistant")
  const next = MessageID.make("msg_search_next")
  const parameters = {
    type: "object" as const,
    properties: { service: { type: "string" as const } },
    required: ["service"],
    additionalProperties: false,
  }
  const currentParameters = { ...parameters, required: [] }
  const searches = [
    { id: "tsc_status", outputID: "tso_StatusExact", name: "lookup_status", description: "Inspect service status." },
    { id: "tsc_logs", outputID: "tso_LogsExact", name: "lookup_logs", description: "Inspect service logs." },
  ].map((search) => ({
    id: search.id,
    outputID: search.outputID,
    input: { arguments: { query: search.name }, call_id: null },
    tool: {
      type: "function",
      name: search.name,
      description: search.description,
      parameters,
      output_schema: null,
      strict: false,
      defer_loading: true,
    },
  }))
  const user = (id: MessageID, text: string): SessionV1.WithParts => ({
    info: { id, sessionID, role: "user", time: { created: 0 }, agent: "build", model: { modelID, providerID } },
    parts: [{ id: PartID.make(`prt_${id}`), sessionID, messageID: id, type: "text", text }],
  })
  const step = (index: number, parts: SessionV1.Part[]): SessionV1.Part[] => {
    const started: SessionV1.Part[] = [
      { id: PartID.make(`prt_start_${index}`), sessionID, messageID: assistant, type: "step-start" },
      ...parts,
    ]
    if (scenario.mode === "open-step") return started
    return [...started, {
      id: PartID.make(`prt_finish_${index}`), sessionID, messageID: assistant, type: "step-finish", reason: "stop",
      cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }]
  }
  const searchParts: SessionV1.Part[] = searches.map((search) => ({
    id: PartID.make(`prt_${search.id}`),
    sessionID,
    messageID: assistant,
    type: "tool",
    callID: search.id,
    tool: "tool_search",
    metadata: { providerExecuted: true, openai: { itemId: search.id } },
    state: {
      status: "completed",
      input: search.input,
      output: scenario.mode === "unusable" && search.id === "tsc_status" ? '{"tools":' : JSON.stringify({
        tools: scenario.mode === "empty-duplicate" ? search.id === "tsc_status" ? [] : [search.tool, search.tool] : [search.tool],
      }),
      title: "tool_search",
      metadata: scenario.mode === "legacy" ||
        ((scenario.mode === "mixed-step" || scenario.mode === "separate-steps") && search.id === "tsc_logs") ? {} : {
        hostedToolSearchOutputId: scenario.mode === "collision"
          ? search.id === "tsc_status" ? "tsc_logs" : "tsc_status"
          : search.outputID,
      },
      time: { start: 1, end: 2, ...(scenario.mode === "unusable" && search.id === "tsc_logs" ? { compacted: 3 } : {}) },
    },
  }))
  const history: SessionV1.WithParts[] = [
    user(first, "Find tools for service status and logs."),
    {
      info: {
        id: assistant,
        sessionID,
        role: "assistant",
        time: { created: 1, completed: 2 },
        parentID: first,
        modelID,
        providerID,
        mode: "build",
        agent: "build",
        path: { cwd: "/", root: "/" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: scenario.mode === "truncated" ? "length" : "stop",
        ...(scenario.mode === "api-error" ? { error: new SessionV1.APIError({ message: "fixture error", isRetryable: false }).toObject() } : {}),
        ...(scenario.mode === "aborted" ? { error: new SessionV1.AbortedError({ message: "fixture aborted" }).toObject() } : {}),
      },
      parts: scenario.mode === "separate-steps" ? searchParts.flatMap((part, index) => step(index, [part])) : [
        ...(scenario.mode === "retry-part" ? [{
          id: PartID.make("prt_retry"), sessionID, messageID: assistant, type: "retry" as const,
          attempt: 1, error: new SessionV1.APIError({ message: "fixture retry", isRetryable: true }).toObject(),
          time: { created: 1 },
        }] : []),
        ...step(0, searchParts),
      ],
    },
    user(next, "Check the service now."),
  ]
  const tools: Record<string, Tool> = Object.fromEntries(
    searches.filter((search) => scenario.mode !== "removed-schema" || search.id !== "tsc_logs").map((search) => [
      search.tool.name,
      {
        description: scenario.mode === "catalog" && search.id === "tsc_status" ? "Current service lookup." : search.tool.description,
        inputSchema: jsonSchema(scenario.mode === "removed-schema" ? currentParameters : parameters),
        providerOptions: SessionTools.deferLoading(undefined),
      },
    ]),
  )
  tools.tool_search = {
    type: "provider",
    id: "openai.tool_search",
    args: {},
    inputSchema: jsonSchema({ type: "object", properties: {} }),
  }
  const repairs: { tool: string; error: string }[] = []
  tools.invalid = tool({
    inputSchema: z.object({ tool: z.string(), error: z.string() }),
    execute: (input) => {
      repairs.push(input)
      return input.error
    },
  })

  yield* provideTmpdirInstance(() => Effect.gen(function* () {
    const llm = yield* LLM.Service
    const user = history[2].info
    if (user.role !== "user") throw new Error("Expected a follow-up user message")
    const alternateID = ModelV2.ID.make("gpt-5.2")
    const alternate = { ...model, id: alternateID, api: { ...model.api, id: alternateID } }
    const original = { model, store: scenario.store }
    const attempts = scenario.mode === "switch"
      ? [original, { model: alternate, store: false }, { model: alternate, store: true }, original]
      : [original]
    for (const [index, attempt] of attempts.entries()) {
      const messages = yield* MessageV2.toModelMessagesEffect(history, attempt.model)
      const result = yield* llm.stream({
        user: { ...user, model: { ...user.model, modelID: attempt.model.id } },
        sessionID,
        model: attempt.model,
        agent: {
          name: "build", mode: "primary", options: { store: attempt.store },
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        },
        permission: scenario.mode === "catalog" ? [{ permission: "lookup_logs", pattern: "*", action: "deny" }] : [],
        system: [],
        messages,
        tools,
        retries: scenario.mode === "parallel" ? 1 : 0,
      }).pipe(Stream.runCollect, Effect.exit)
      expect(Exit.isFailure(result)).toBe(scenario.mode !== "catalog" && scenario.mode !== "parallel")
      if (scenario.mode === "catalog" && Exit.isSuccess(result)) {
        expect(result.value).toContainEqual(expect.objectContaining({ type: "tool-call", name: "invalid" }))
      }
      expect(requests).toHaveLength(scenario.mode === "parallel" ? 2 : index + 1)
    }
  }), {
    git: false,
    config: {
      enabled_providers: ["openai"],
      provider: { openai: { npm: model.api.npm, api: model.api.url, options: { apiKey: "fixture", baseURL: model.api.url } } },
    },
  })

  const [firstRequest, retriedRequest] = requests
  if (scenario.mode === "parallel") expect(retriedRequest).toBe(firstRequest)
  if (scenario.mode === "parallel" || scenario.mode === "switch" || scenario.mode === "separate-steps") {
    const body = z.record(z.string(), z.unknown()).parse(JSON.parse(firstRequest))
    const input = z.array(z.record(z.string(), z.unknown())).parse(body.input)
    const outputs = input.filter((item) => item.type === "tool_search_output")
    expect(outputs).toEqual((scenario.mode === "separate-steps" ? searches.slice(0, 1) : searches).map((search) => ({
      type: "tool_search_output",
      id: search.outputID,
      execution: "server",
      call_id: null,
      status: "completed",
      tools: [search.tool],
    })))
    const ids = input.flatMap((item) => typeof item.id === "string" ? [item.id] : [])
    expect(new Set(ids).size).toBe(ids.length)
    expect(bodyDigest(JSON.stringify({ ...body, input: input.filter((item) => item.type !== "tool_search_output") })))
      .toBe(parentInline)
  } else {
    expect(bodyDigest(firstRequest)).toBe(parentFallback[scenario.mode])
  }
  if (scenario.mode === "catalog") {
    expect(repairs).toEqual([{ tool: "lookup_retired", error: expect.stringMatching(/unavailable tool.*lookup_retired/i) }])
  }
  if (scenario.mode === "switch") {
    expect(requests.slice(1, 3).map(bodyDigest)).toEqual([
      "1b146399570ee9d5dcc40cfb794142e08b8fdfcbf365464f14d3e975bd5699f0",
      "f3929a2f76bfa1c4261736a7bb79634a0b80f2966dff845be2146336f4871d27",
    ])
    expect(requests[3]).toBe(firstRequest)
  }
})

for (const scenario of cases) it.live(scenario.name, () => replay(scenario))

function bodyDigest(body: string) {
  return new Bun.CryptoHasher("sha256").update(body).digest("hex")
}

function vanishedToolResponse() {
  const item = { type: "function_call", id: "fc_retired", call_id: "call_retired", name: "lookup_retired", arguments: "{}", status: "completed" }
  const response = {
    id: "resp_retired",
    object: "response",
    created_at: 1,
    model: "gpt-5.4",
    status: "completed",
    error: null,
    output: [item],
    usage: { input_tokens: 8, output_tokens: 5, total_tokens: 13 },
  }
  const events = [
    { type: "response.created", response },
    { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ]
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  })
}
