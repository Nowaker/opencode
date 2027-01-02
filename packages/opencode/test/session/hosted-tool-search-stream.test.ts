import { expect } from "bun:test"
import { NodeServices } from "@effect/platform-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { jsonSchema, tool, type Tool } from "ai"
import { Effect, Layer } from "effect"
import type { Agent } from "@/agent/agent"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Provider } from "@/provider/provider"
import { MessageV2 } from "@/session/message-v2"
import { SessionProcessor } from "@/session/processor"
import { MessageID, PartID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionTools } from "@/session/tools"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([SessionProcessor.node, Session.node, SessionProjector.node, Provider.node]), [
  [RuntimeFlags.node, RuntimeFlags.layer({ experimentalNativeLlm: false })],
]).pipe(Layer.provideMerge(NodeServices.layer)))

const ref = { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-5.4") }
const parameters = { type: "object", properties: {}, additionalProperties: false } as const
const declaration = {
  type: "function", name: "lookup_status", description: "Look up status.", parameters,
  output_schema: null, strict: false, defer_loading: true,
}
const reasoning = { type: "reasoning", id: "rs_stream", encrypted_content: "encrypted-stream-fixture", summary: [] }
const search = {
  type: "tool_search_call", id: "tsc_stream", execution: "server", status: "completed",
  call_id: null, arguments: { query: "status" },
}
const output = {
  type: "tool_search_output", id: "tso_original_stream", execution: "server", status: "completed",
  call_id: null, tools: [declaration],
}
const call = {
  type: "function_call", id: "fc_stream", call_id: "call_local_stream", name: "lookup_status",
  arguments: "{}", status: "completed",
}

for (const scenario of ["completed", "incomplete", "failed", "incomplete child"] as const)
it.live(`replays a streamed search only from a normally finished step (${scenario})`, () =>
  Effect.gen(function* () {
    const status = scenario === "incomplete child" ? "completed" : scenario
    const requests: { input: Record<string, unknown>[] }[] = []
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      routes: {
        "/v1/responses": {
          POST: async (request) => {
            requests.push(await request.json())
            if (requests.length !== 1) return Response.json({ error: { message: "replay captured" } }, { status: 400 })
            const response = {
              id: "resp_stream", created_at: 1, model: ref.modelID, status,
              error: status === "failed" ? { code: "server_error", message: "fixture failed" } : null,
              ...(status === "incomplete" && { incomplete_details: { reason: "max_output_tokens" } }),
              usage: { input_tokens: 8, output_tokens: 5, total_tokens: 13 },
            }
            const events = [
              { type: "response.created", response },
              ...[reasoning, search, scenario === "completed" ? output : { ...output, status: "incomplete" },
                ...(status === "completed" ? [call] : [])].flatMap((item, output_index) => [
                { type: "response.output_item.added", output_index, item: item === call ? { ...call, arguments: "" } : item },
                { type: "response.output_item.done", output_index, item },
              ]),
              { type: `response.${status}`, response },
            ]
            return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
              headers: { "content-type": "text/event-stream" },
            })
          },
        },
      },
    })

    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const provider = yield* Provider.Service
      const processors = yield* SessionProcessor.Service
      const model = yield* provider.getModel(ref.providerID, ref.modelID)
      const sessionID = (yield* sessions.create({})).id
      const agent: Agent.Info = {
        name: "build", mode: "primary", options: { store: false },
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      }
      const tools: Record<string, Tool> = {
        tool_search: {
          type: "provider", id: "openai.tool_search", args: {}, inputSchema: jsonSchema(parameters),
        },
        lookup_status: tool({
          description: declaration.description, inputSchema: jsonSchema(parameters),
          providerOptions: SessionTools.deferLoading(undefined), execute: () => "fixture status",
        }),
      }
      for (const text of ["Find and check status.", "What did it report?"]) {
        const user = yield* sessions.updateMessage({
          id: MessageID.ascending(), role: "user", sessionID, agent: agent.name, model: ref,
          time: { created: Date.now() },
        })
        yield* sessions.updatePart({ id: PartID.ascending(), type: "text", sessionID, messageID: user.id, text })
        const messages = yield* MessageV2.toModelMessagesEffect(yield* sessions.messages({ sessionID }), model)
        const assistant = yield* sessions.updateMessage({
          id: MessageID.ascending(), role: "assistant", sessionID, parentID: user.id, agent: agent.name, mode: agent.name,
          modelID: ref.modelID, providerID: ref.providerID, path: { cwd: dir, root: dir }, cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: Date.now() },
        })
        const handle = yield* processors.create({ assistantMessage: assistant, sessionID, model })
        yield* handle.process({ user, sessionID, model, agent, system: [], messages, tools, retries: 0 })
        if (text === "Find and check status.") {
          if (status === "completed") expect(handle.message.error).toBeUndefined()
          const persisted = (yield* sessions.messages({ sessionID })).find(({ info }) => info.id === assistant.id)
          expect(persisted?.parts).toContainEqual(expect.objectContaining({ type: "tool", tool: "tool_search", callID: search.id }))
          if (status === "completed") {
            expect(persisted?.info).toMatchObject({ finish: "tool-calls", time: { completed: expect.any(Number) } })
            expect(persisted?.parts).toContainEqual(expect.objectContaining({ type: "step-start" }))
            expect(persisted?.parts.find((part) => part.type === "step-finish")).toMatchObject({
              reason: "tool-calls",
            })
            expect(persisted?.parts).toContainEqual(expect.objectContaining({
              type: "tool", tool: "tool_search", callID: search.id,
              state: expect.objectContaining({
                status: "completed", metadata: expect.objectContaining({ hostedToolSearchOutputId: output.id }),
              }),
            }))
          }
        }
      }
    }), {
      git: false,
      config: {
        enabled_providers: [ref.providerID],
        provider: { openai: {
          npm: "@ai-sdk/openai", options: { baseURL: new URL("/v1", server.url).href, apiKey: "fixture" },
          models: { [ref.modelID]: { limit: { context: 100_000, output: 10_000 } } },
        } },
      },
    })

    expect(requests).toHaveLength(2)
    if (status !== "completed") {
      expect(requests[1].input.filter((item) =>
        item.type === "tool_search_call" || item.type === "tool_search_output" || item.name === "tool_search",
      )).toEqual([search])
      return
    }
    expect(requests[1].input.filter((item) => item.role !== "developer" && item.role !== "system")).toEqual([
      { role: "user", content: [{ type: "input_text", text: "Find and check status." }] },
      { type: "reasoning", encrypted_content: reasoning.encrypted_content, summary: [] },
      search,
      output,
      { type: "function_call", call_id: call.call_id, name: call.name, arguments: call.arguments },
      { type: "function_call_output", call_id: call.call_id, output: "fixture status" },
      { role: "user", content: [{ type: "input_text", text: "What did it report?" }] },
    ])
  }),
)
