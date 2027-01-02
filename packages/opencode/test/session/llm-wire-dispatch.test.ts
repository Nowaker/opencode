import { expect } from "bun:test"
import { jsonSchema, type Tool } from "ai"
import { Effect, Stream } from "effect"
import { FetchHttpClient } from "effect/unstable/http"
import { z } from "zod"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Provider } from "@/provider/provider"
import { MeridianRouting } from "@/provider/meridian-routing"
import { codexFetch, ownedFetch } from "@/provider/wire-dispatch"
import { LLM } from "@/session/llm"
import { MessageID, SessionID } from "@/session/schema"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const root = LayerNode.group([LLM.node, Provider.node, CrossSpawnSpawner.node])
const external = testEffect(
  AppNodeBuilder.build(root, [[RuntimeFlags.node, RuntimeFlags.layer({ experimentalNativeLlm: false })]]),
)
const native = testEffect(
  AppNodeBuilder.build(root, [[RuntimeFlags.node, RuntimeFlags.layer({ experimentalNativeLlm: true })]]),
)
const schema = jsonSchema({ type: "object", properties: {} })
const lookup = { description: "Look up a fixture", inputSchema: schema }
const wire = z.object({
  tools: z.array(z.record(z.string(), z.unknown())).default([]),
  mcp_servers: z.array(z.record(z.string(), z.unknown())).optional(),
})

function providerTool(id: `${string}.${string}`): Tool {
  return { type: "provider", id, args: {}, inputSchema: schema }
}

const search = {
  tool_search: providerTool("openai.tool_search"),
  lookup: { ...lookup, providerOptions: { openai: { deferLoading: true } } },
}

type Attempt = {
  tools: Record<string, Tool>
  wireTools: Record<string, unknown>[]
  hosted: boolean
  permission?: LLM.StreamInput["permission"]
  mcpServers?: { type: "url"; name: string; url: string }[]
}

function checkWire(options: {
  provider: "anthropic" | "openai" | "groq"
  attempts: Attempt[]
  retry?: boolean
  fetch?: typeof fetch
  route?: "meridian" | "meridian-stale-port" | "direct"
}) {
  return Effect.gen(function* () {
    const observations: boolean[] = []
    const requests: { pathname: string; body: z.infer<typeof wire>; observations: boolean[] }[] = []
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            const pathname = new URL(request.url).pathname
            if (pathname === "/v1/models") return Response.json({ object: "list", data: [] })
            const body = wire.parse(await request.json())
            requests.push({ pathname, body, observations: observations.slice() })
            return Response.json(
              { error: { message: "fixture stopped the stream", type: "invalid_request_error" } },
              {
                status: options.retry && requests.length === 1 ? 503 : 400,
                headers: { "retry-after-ms": "1" },
              },
            )
          },
        }),
      ),
      (server) =>
        Effect.sync(() => {
          void server.stop(true)
        }),
    )

    const pathname = options.provider === "anthropic"
      ? "/v1/messages"
      : options.provider === "openai" ? "/v1/responses" : "/v1/chat/completions"
    const directOrigin = `https://api.${options.provider}.com`
    const meridianOrigin = new URL(server.url)
    if (options.route === "meridian-stale-port") meridianOrigin.port = server.port === 65535 ? "65534" : "65535"
    const sender = options.route === "direct"
      ? ownedFetch(codexFetch(Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
          expect(String(input)).toBe(directOrigin + pathname)
          return fetch(new URL(pathname, server.url), init)
        }, fetch)))
      : options.fetch
    const providerID = ProviderV2.ID.make(options.provider)
    const modelID = ModelV2.ID.make(
      options.provider === "anthropic"
        ? "claude-sonnet-4-5"
        : options.provider === "groq"
          ? "llama-3.3-70b-versatile"
          : "gpt-5.2",
    )
    yield* provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const provider = yield* Provider.Service
          const model = yield* provider.getModel(providerID, modelID)
          const llm = yield* LLM.Service
          const sessionID = SessionID.make("ses_wire_dispatch")
          for (const attempt of options.attempts) {
            const request = llm
              .stream({
                model: attempt.mcpServers
                  ? { ...model, options: { ...model.options, mcpServers: attempt.mcpServers } }
                  : model,
                sessionID,
                user: {
                  id: MessageID.ascending(),
                  sessionID,
                  model: { providerID, modelID },
                  role: "user",
                  agent: "build",
                  time: { created: 0 },
                },
                agent: { name: "build", mode: "primary", options: {}, permission: [] },
                system: [],
                messages: [{ role: "user", content: "Wire dispatch fixture" }],
                tools: attempt.tools,
                permission: attempt.permission,
                onDispatch: (hosted) => {
                  observations.push(hosted)
                },
              })
              .pipe(Stream.runDrain, Effect.exit)
            const result = yield* (sender
              ? request.pipe(Effect.provideService(FetchHttpClient.Fetch, sender))
              : request)
            expect(result._tag).toBe("Failure")
          }
        }),
      {
        config: {
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              name: providerID,
              npm: `@ai-sdk/${options.provider}`,
              models: { [modelID]: { name: modelID, tool_call: true, limit: { context: 100_000, output: 10_000 } } },
              options: { apiKey: "fixture", baseURL: `${options.route === "direct" ? directOrigin : server.url.origin}/v1` },
            },
          },
        },
      },
    ).pipe(Effect.provideService(MeridianRouting.Trust, options.route === "meridian" || options.route === "meridian-stale-port" ? {
      claudeInferenceURL: new URL("/v1/messages", meridianOrigin).href,
      chatgptBaseURL: meridianOrigin.origin,
    } : {}))

    const attempts = options.retry ? [options.attempts[0], ...options.attempts] : options.attempts
    expect(observations).toEqual(attempts.map((attempt) => attempt.hosted))
    expect(requests).toEqual(
      attempts.map((attempt, index) => ({
        pathname,
        observations: attempts.slice(0, index + 1).map((attempt) => attempt.hosted),
        body: {
          tools: attempt.wireTools.map((tool) => expect.objectContaining(tool)),
          ...(attempt.mcpServers?.length ? { mcp_servers: attempt.mcpServers } : {}),
        },
      })),
    )
  })
}

external.live("Claude deferred functions leave the watchdog eligible", () =>
  checkWire({
    provider: "anthropic",
    route: "meridian",
    attempts: [
       {
         tools: { lookup: { ...lookup, providerOptions: { anthropic: { deferLoading: true } } } },
         wireTools: [{ name: "lookup", defer_loading: true }],
         hosted: false,
       },
      {
        tools: {
          lookup: { ...lookup, providerOptions: { anthropic: { deferLoading: true } } },
          tool_search_tool_regex: providerTool("anthropic.tool_search_regex_20251119"),
        },
        wireTools: [{ name: "lookup", defer_loading: true }, { type: "tool_search_tool_regex_20251119" }],
        hosted: false,
      },
    ],
  }),
)

external.live("Claude MCP servers disable the watchdog even without a tools array", () =>
  checkWire({
    provider: "anthropic",
    route: "meridian",
    attempts: [
      {
        tools: {},
        wireTools: [],
        mcpServers: [{ type: "url", name: "fixture", url: "https://fixture.invalid/mcp" }],
        hosted: true,
      },
      { tools: { lookup }, wireTools: [{ name: "lookup" }], mcpServers: [], hosted: false },
    ],
  }),
)

external.live("Responses observes each outgoing body without carrying hosted permission into later sends", () =>
  checkWire({
    provider: "openai",
    route: "meridian",
    attempts: [
      { tools: { web_search: providerTool("openai.web_search") }, wireTools: [{ type: "web_search" }], hosted: true },
      {
        tools: search,
        wireTools: [{ type: "function", name: "lookup", defer_loading: true }, { type: "tool_search" }],
        hosted: false,
      },
      {
        tools: { ...search, StructuredOutput: lookup },
        permission: [{ permission: "lookup", pattern: "*", action: "deny" }],
        wireTools: [{ type: "function", name: "StructuredOutput" }],
        hosted: false,
      },
      {
        tools: { apply_patch: providerTool("openai.apply_patch") },
        wireTools: [{ type: "apply_patch" }],
        hosted: true,
      },
    ],
  }),
)

external.live("an unknown OpenAI-compatible Responses route cannot arm the watchdog", () =>
  checkWire({
    provider: "openai",
    attempts: [{ tools: { lookup }, wireTools: [{ type: "function", name: "lookup" }], hosted: true }],
  }),
)

external.live("a Meridian Responses route on a different port than configured cannot arm the watchdog", () =>
  checkWire({
    provider: "openai",
    route: "meridian-stale-port",
    attempts: [{ tools: { lookup }, wireTools: [{ type: "function", name: "lookup" }], hosted: true }],
  }),
)

native.live("native lowering sends a function and reports it again on retry", () =>
  checkWire({
    provider: "openai",
    route: "direct",
    retry: true,
    attempts: [
      {
        tools: { web_search: providerTool("openai.web_search") },
        wireTools: [{ type: "function", name: "web_search" }],
        hosted: false,
      },
    ],
  }),
)

native.live("direct Anthropic Messages can arm the watchdog for local functions", () =>
  checkWire({
    provider: "anthropic",
    route: "direct",
    attempts: [{ tools: { lookup }, wireTools: [{ name: "lookup" }], hosted: false }],
  }),
)

native.live("native fallback reports the unclassified Groq SDK send exactly once", () =>
  checkWire({
    provider: "groq",
    attempts: [
      {
        tools: { lookup },
        wireTools: [{ type: "function", function: expect.objectContaining({ name: "lookup" }) }],
        hosted: true,
      },
    ],
  }),
)

native.live("a native transport rewrite cannot arm the watchdog based on the pre-rewrite body", () =>
  checkWire({
    provider: "openai",
    fetch: Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = await new Response(init?.body).json()
      return fetch(input, { ...init, body: JSON.stringify({ ...body, tools: [{ type: "web_search" }] }) })
    }, fetch),
    attempts: [{ tools: { lookup }, wireTools: [{ type: "web_search" }], hosted: true }],
  }),
)
