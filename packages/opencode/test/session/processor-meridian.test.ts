import { expect } from "bun:test"
import { APICallError, tool } from "ai"
import { Clock, Effect, Fiber, Layer, Stream } from "effect"
import { existsSync, readFileSync } from "node:fs"
import { z } from "zod"
import path from "node:path"
import type { Agent } from "@/agent/agent"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { LLMEvent } from "@opencode-ai/llm"
import { Busy } from "@/busy"
import { EventV2Bridge } from "@/event-v2-bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { MeridianRouting } from "@/provider/meridian-routing"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import { SessionProcessor } from "@/session/processor"
import { MessageV2 } from "@/session/message-v2"
import { MessageID } from "@/session/schema"
import { Session } from "@/session/session"
import { provideTmpdirInstance, tmpdirScoped } from "../fixture/fixture"
import { it as effectTest, pollWithTimeout, testEffect } from "../lib/effect"

const routes = LayerNode.group([SessionProcessor.node, Session.node, Provider.node, EventV2Bridge.node, CrossSpawnSpawner.node])
const it = testEffect(LayerNode.compile(routes))
const claude = { providerID: ProviderV2.ID.make("anthropic-meridian"), modelID: ModelV2.ID.make("claude-alias") }
const chatgpt = { providerID: ProviderV2.ID.make("openai-meridian"), modelID: ModelV2.ID.make("gpt-alias") }
const wireClaude = "claude-wire"
const wireChatgpt = "gpt-5.5-wire"
const agent: Agent.Info = { name: "build", mode: "primary", options: {}, permission: [] }

function refusal(requestID: string | null, proof: Record<string, unknown> = {}) {
  return {
    type: "error",
    error: {
      type: "rate_limit_error",
      code: "no_routable_account",
      request_id: requestID,
      route_refusal: {
        version: 1,
        phase: "before_inference",
        sent: false,
        provider: "claude",
        model: wireClaude,
        reason: "quota_exhausted",
        ...proof,
      },
    },
  }
}

function serve(handle: (request: Request) => Response | Promise<Response>) {
  return Effect.acquireRelease(
    Effect.sync(() => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle })),
    (server) => Effect.promise(() => server.stop(true)),
  )
}

function fixture(url: URL, ref: typeof claude, wireVariant = "high") {
  return {
    config: {
      enabled_providers: [ref.providerID],
      provider: {
        [ref.providerID]: {
          npm: ref === claude ? "@ai-sdk/anthropic" : "@ai-sdk/openai",
          options: { baseURL: new URL("/v1", url).href, apiKey: "test-only" },
          models: {
            [ref.modelID]: {
              id: ref === claude ? wireClaude : wireChatgpt,
              name: ref.modelID,
              reasoning: true,
              tool_call: true,
              limit: { context: 100_000, output: 10_000 },
              variants: { high: ref === chatgpt ? { reasoningEffort: wireVariant } : { effort: wireVariant } },
            },
          },
        },
      },
    },
  }
}

const attempt = Effect.fnUntraced(function* (dir: string, ref: typeof claude, extra?: Partial<LLM.StreamInput>) {
  const sessions = yield* Session.Service
  const provider = yield* Provider.Service
  const processors = yield* SessionProcessor.Service
  const events = yield* EventV2Bridge.Service
  const model = yield* provider.getModel(ref.providerID, ref.modelID)
  const sessionID = (yield* sessions.create({})).id
  const user = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: "build",
    model: { ...ref, variant: "high" },
    time: { created: Date.now() },
  })
  const assistant = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "assistant",
    sessionID,
    mode: "build",
    agent: "build",
    path: { cwd: dir, root: dir },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    parentID: user.id,
    time: { created: Date.now() },
  })
  const errors: unknown[] = []
  const unlisten = yield* events.listen((event) =>
    Effect.sync(() => {
      if (event.type === Session.Event.Error.type) errors.push(event.data)
    }),
  )
  const handle = yield* processors.create({ assistantMessage: assistant, sessionID, model })
  const input: LLM.StreamInput = {
    user,
    sessionID,
    model,
    agent,
    system: [],
    messages: [{ role: "user", content: "sensitive prompt" }],
    tools: {},
    ...extra,
  }
  const result = yield* handle.process(input).pipe(Effect.ensuring(unlisten))
  return { handle, result, errors, input }
})

it.live("binds trusted Claude refusals to fresh per-fetch IDs and the wire model, without a session error", () =>
  Effect.gen(function* () {
    const ids: (string | null)[] = []
    const server = yield* serve(async (request) => {
      const id = request.headers.get("x-request-id")
      ids.push(id)
      expect(request.headers.get("x-meridian-route-refusal")).toBe("1")
      const body: unknown = await request.json()
      expect(body).toMatchObject({ model: wireClaude })
      return Response.json(refusal(id), { status: 429 })
    })
    const url = new URL("/v1/messages", server.url).href
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      for (const index of [0, 1]) {
        const { handle, result, errors } = yield* attempt(dir, claude)
        const requestID = ids[index]
        if (!requestID) throw new Error("Expected a request ID on the trusted inference POST")
        expect(result).toBe("stop")
        expect(handle.routeRefusal).toEqual({ type: "claude", requestID, wireModel: wireClaude, variant: "high", reason: "quota_exhausted" })
        expect(handle.hasEffects).toBe(false)
        expect(handle.refusal?.code).toBe("no_routable_account")
        expect(errors).toEqual([])
      }
      const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
      expect(ids).toEqual([expect.stringMatching(uuid), expect.stringMatching(uuid)])
      expect(new Set(ids).size).toBe(2)
    }), fixture(server.url, claude)).pipe(Effect.provideService(MeridianRouting.Trust, { claudeInferenceURL: url }))
  }),
)

for (const fault of ["none", "missing marker", "wrong variant", "wrong request", "wrong model"] as const) {
  it.live(`only accepts a GPT wire refusal bound to the exact request: ${fault}`, () =>
    Effect.gen(function* () {
      const requests: (string | null)[] = []
      const server = yield* serve(async (request) => {
        if (request.method === "GET") return Response.json({ data: [{ id: wireChatgpt }] })
        const id = request.headers.get("x-request-id")
        requests.push(id)
        expect(request.headers.get("x-meridian-route-refusal")).toBe("1")
        expect(await request.json()).toMatchObject({ model: wireChatgpt, reasoning: { effort: "high" } })
        return Response.json({
          error: {
            type: "rate_limit_error",
            code: "no_routable_account",
            request_id: fault === "wrong request" ? "stale-id" : id,
            route_refusal: {
              version: 1,
              phase: "before_inference",
              sent: false,
              provider: "chatgpt",
              model: fault === "wrong model" ? "other" : wireChatgpt,
              variant: fault === "wrong variant" ? "medium" : "high",
              reason: "quota_exhausted",
            },
          },
        }, { status: 429, headers: fault === "missing marker" ? undefined : { "x-meridian-route-refusal": "1" } })
      })
      const { handle } = yield* provideTmpdirInstance((dir) => attempt(dir, chatgpt), fixture(server.url, chatgpt)).pipe(
        Effect.provideService(MeridianRouting.Trust, {
          chatgptAvailabilityURL: new URL("/profiles/route-availability", server.url).href,
          availabilityTimeoutMs: 60_000,
        }),
      )
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
      expect(handle.refusal?.code).toBe("no_routable_account")
      if (fault !== "none") {
        expect(handle.routeRefusal).toBeUndefined()
        return
      }
      expect(handle.routeRefusal).toMatchObject({ type: "chatgpt", requestID: requests[0], wireModel: wireChatgpt, variant: "high" })
    }),
  )
}

for (const fault of ["wrong id", "wrong model", "sent", "wrong path", "redirect"] as const) {
  it.live(`does not authorize a switch on Claude refusal with ${fault}`, () =>
    Effect.gen(function* () {
      let redirected = 0
      let redirectsSent = 0
      const server = yield* serve((request) => {
        const id = request.headers.get("x-request-id")
        const url = new URL(request.url)
        expect(request.headers.get("x-meridian-route-refusal")).toBe(fault === "wrong path" ? null : "1")
        if (fault === "redirect" && url.pathname === "/v1/messages") {
          redirectsSent++
          return Response.redirect(new URL("/redirected", url), 307)
        }
        if (url.pathname === "/redirected") redirected++
        return Response.json(refusal(
          fault === "wrong id" ? "stale-id" : id,
          fault === "wrong model" ? { model: claude.modelID } : fault === "sent" ? { sent: true } : {},
        ), { status: 429 })
      })
      const url = new URL(fault === "wrong path" ? "/v1/messages-other" : "/v1/messages", server.url).href
      const { handle } = yield* provideTmpdirInstance((dir) => attempt(dir, claude), fixture(server.url, claude)).pipe(
        Effect.provideService(MeridianRouting.Trust, { claudeInferenceURL: url }),
      )
      expect(handle.routeRefusal).toBeUndefined()
      expect(redirected).toBe(0)
      if (fault === "redirect") {
        expect(redirectsSent).toBe(1)
        expect(handle.message.error?.name).toBe("APIError")
        return
      }
      expect(handle.refusal?.code).toBe("no_routable_account")
    }),
  )
}

const refusedByFilter = { code: "cyber_policy", message: "flagged" }
// The numbers look like a server error, which would be worth another try.
for (const event of [
  { type: "error", sequence_number: 500, error: { type: "invalid_request", ...refusedByFilter, param: null } },
  { type: "response.failed", sequence_number: 500, response: { id: "resp_500", status: "failed", error: refusedByFilter } },
]) for (const begun of [false, true]) {
  it.live(`sends a request ChatGPT's safety filter refused once, as ${event.type}${begun ? " after the reply has begun" : ""}`, () =>
    Effect.gen(function* () {
      let requests = 0
      const server = yield* serve((request) => {
        if (request.method === "GET") return Response.json({ data: [{ id: wireChatgpt }] })
        // Another try would end here at once.
        if (++requests > 1) return Response.json({ error: { message: "no second request" } }, { status: 400 })
        const item = { type: "message", id: "msg_begun", phase: "final_answer" }
        const events = [
          ...(begun ? [
            { type: "response.created", response: { id: "resp_500", created_at: 1, model: wireChatgpt } },
            { type: "response.output_item.added", output_index: 0, item },
            { type: "response.output_text.delta", item_id: item.id, delta: "begun" },
          ] : []),
          event,
        ]
        return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })
      })
      const { handle, result, errors } = yield* provideTmpdirInstance((dir) => attempt(dir, chatgpt), fixture(server.url, chatgpt))
      expect(requests).toBe(1)
      expect(result).toBe("stop")
      expect(handle.message.error).toMatchObject({ name: "APIError", data: { message: "flagged", isRetryable: false } })
      expect(JSON.stringify(handle.message.error)).toContain("cyber_policy")
      expect(errors).toHaveLength(1)
    }),
  )
}

for (const outcome of ["allowed", "mapped effort", "sticky failure", "revoked", "budget rejected", "wire variant mismatch", "untrusted destination"] as const) {
  it.live(`fences the real alternate HTTP request when ${outcome}`, () =>
    Effect.gen(function* () {
      const requests: unknown[] = []
      const gates: string[] = []
      const server = yield* serve(async (request) => {
        if (request.method === "GET") return Response.json({ data: [{ id: wireChatgpt }] })
        requests.push(await request.json())
        return Response.json({ error: { message: "Alternate failed after dispatch" } }, { status: 400 })
      })
      const { handle, result, errors } = yield* provideTmpdirInstance((dir) => attempt(dir, chatgpt, {
        retries: outcome === "sticky failure" ? undefined : 0,
        small: outcome === "wire variant mismatch",
        agent: outcome === "wire variant mismatch" ? { ...agent, options: { reasoningEffort: "low" } } : agent,
        validateRequest: (prepared) => Effect.sync(() => {
          gates.push("validated")
          expect(prepared.messages).toContainEqual({ role: "user", content: "sensitive prompt" })
          return outcome !== "budget rejected"
        }),
        beforeDispatch: () => Effect.sync(() => {
          gates.push("decision")
          return outcome === "allowed" || outcome === "mapped effort" || outcome === "sticky failure" || outcome === "untrusted destination"
        }),
      }), fixture(server.url, chatgpt, outcome === "mapped effort" ? "medium" : "high")).pipe(
        Effect.provideService(MeridianRouting.Trust, {
          chatgptAvailabilityURL: outcome === "untrusted destination" ? undefined : new URL("/profiles/route-availability", server.url).href,
          availabilityTimeoutMs: 60_000,
        }),
      )
      expect(result).toBe("stop")
      if (outcome === "allowed" || outcome === "mapped effort" || outcome === "sticky failure") {
        const expected = outcome === "mapped effort" ? "medium" : "high"
        expect(requests).toEqual([expect.objectContaining({ model: wireChatgpt, reasoning: expect.objectContaining({ effort: expected }) })])
        expect(gates).toEqual(["validated", "decision"])
        expect(handle.dispatchBlocked).toBe(false)
        expect(handle.message.error?.name).toBe("APIError")
        expect(errors).toHaveLength(outcome === "sticky failure" ? 1 : 0)
        return
      }
      expect(requests).toEqual([])
      expect(gates).toEqual(outcome === "revoked" ? ["validated", "decision"] : outcome === "budget rejected" ? ["validated"] : [])
      expect(handle.dispatchBlocked).toBe(true)
      expect(errors).toEqual([])
    }),
  )
}

for (const outcome of ["refused after dispatch", "mapped effort", "ordinary failure", "revoked", "budget rejected", "effort mismatch", "untrusted", "missing fence"] as const) {
  it.live(`fences the Claude preferred return when ${outcome}`, () =>
    Effect.gen(function* () {
      const requests: { id: string | null; body: unknown }[] = []
      const gates: string[] = []
      const server = yield* serve(async (request) => {
        expect(new URL(request.url).pathname).toBe("/v1/messages")
        expect(request.method).toBe("POST")
        expect(request.headers.get("x-api-key")).not.toBe("probe-test-key")
        expect(request.headers.get("x-meridian-route-refusal")).toBe("1")
        const id = request.headers.get("x-request-id")
        requests.push({ id, body: await request.json() })
        if (outcome === "refused after dispatch") return Response.json(refusal(id), { status: 429 })
        return Response.json({ type: "error", error: { type: "invalid_request_error", message: "Claude rejected the request" } }, { status: 400 })
      })
      const { handle, result, errors } = yield* provideTmpdirInstance(
        (dir) => attempt(dir, claude, {
          preferredReturn: true,
          retries: 0,
          small: outcome === "effort mismatch",
          agent: outcome === "effort mismatch" ? { ...agent, options: { effort: "low" } } : agent,
          validateRequest: (prepared) => Effect.sync(() => {
            gates.push("validated")
            expect(prepared.messages).toContainEqual({ role: "user", content: "sensitive prompt" })
            return outcome !== "budget rejected"
          }),
          beforeDispatch: outcome === "missing fence" ? undefined : () => Effect.sync(() => {
            gates.push("decision")
            return outcome !== "revoked"
          }),
        }),
        fixture(server.url, claude, outcome === "mapped effort" ? "medium" : "high"),
      ).pipe(Effect.provideService(MeridianRouting.Trust, {
        claudeInferenceURL: outcome === "untrusted" ? new URL("/wrong/v1/messages", server.url).href : new URL("/v1/messages", server.url).href,
        availabilityAPIKey: "probe-test-key",
      }))
      expect(result).toBe("stop")
      if (outcome === "refused after dispatch" || outcome === "mapped effort" || outcome === "ordinary failure") {
        const expected = outcome === "mapped effort" ? "medium" : "high"
        expect(gates).toEqual(["validated", "decision"])
        expect(requests).toEqual([{
          id: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/),
          body: expect.objectContaining({ model: wireClaude, output_config: { effort: expected } }),
        }])
        expect(handle.dispatchBlocked).toBe(false)
        if (outcome === "refused after dispatch") {
          expect(handle.routeRefusal).toMatchObject({ requestID: requests[0].id, wireModel: wireClaude, variant: expected, reason: "quota_exhausted" })
          expect(errors).toEqual([])
          return
        }
        expect(handle.message.error?.name).toBe("APIError")
        expect(errors).toHaveLength(1)
        return
      }
      expect(requests).toEqual([])
      expect(gates).toEqual(outcome === "revoked" ? ["validated", "decision"] : outcome === "budget rejected" ? ["validated"] : [])
      expect(handle.dispatchBlocked).toBe(true)
      expect(errors).toEqual([])
    }),
  )
}

for (const effect of ["local dispatch", "hosted tool call", "visible text"] as const) {
  const refusalError = new APICallError({
    message: "No routable Claude account: exhausted",
    url: "http://127.0.0.1/v1/messages",
    requestBodyValues: undefined,
    statusCode: 429,
  })
  const replacement = Layer.succeed(LLM.Service, {
    stream: (input) => {
      switch (effect) {
        case "local dispatch":
          return Stream.fromEffectDrain(Effect.promise(async () => {
            await input.tools.lookup.execute?.({}, { toolCallId: "local", messages: [] })
          })).pipe(Stream.concat(Stream.fail(refusalError)))
        case "hosted tool call":
          return Stream.make(LLMEvent.toolCall({ id: "hosted", name: "lookup", input: {}, providerExecuted: true }))
            .pipe(Stream.concat(Stream.fail(refusalError)))
        case "visible text":
          return Stream.make(LLMEvent.textStart({ id: "text" }), LLMEvent.textDelta({ id: "text", text: "partial" }))
            .pipe(Stream.concat(Stream.fail(refusalError)))
      }
    },
  })
  const itEffects = testEffect(LayerNode.compile(routes, [[LLM.node, replacement]]))
  // A step that is parked is asked for again without the call, and the provider could run it a second time.
  const parks = effect !== "hosted tool call"
  itEffects.live(parks
    ? `preserves proof of ${effect} when the refusal has no later stream events`
    : "a refusal after a call only the provider ran ends the step with the error instead of parking it, and preserves its proof", () =>
    Effect.gen(function* () {
      let calls = 0
      const { handle, errors } = yield* provideTmpdirInstance((dir) => attempt(dir, claude, {
        tools: { lookup: tool({ inputSchema: z.object({}), execute: async () => { calls++; return "done" } }) },
      }), fixture(new URL("http://127.0.0.1:1"), claude))
      expect(calls).toBe(effect === "local dispatch" ? 1 : 0)
      expect(handle.hasEffects).toBe(true)
      expect(handle.routeRefusal).toBeUndefined()
      expect(handle.refusal?.code).toBe(parks ? "no_routable_account" : undefined)
      expect(handle.message.error?.name).toBe(parks ? undefined : "APIError")
      expect(errors).toHaveLength(parks ? 0 : 1)
    }),
  )
}

for (const ordering of ["before", "after"] as const) {
  const call = LLMEvent.toolCall({ id: "held", name: "lookup", input: { query: "held" } })
  const deferred = { reason: "paused", at: 400, switched: true }
  const result = LLMEvent.toolResult({
    id: "held",
    name: "lookup",
    result: { type: "json", value: { title: "", output: "", metadata: { deferred } } },
  })
  const llm = Layer.succeed(LLM.Service, {
    stream: () => Stream.fromIterable(ordering === "before" ? [result, call] : [call, result]),
  })
  testEffect(LayerNode.compile(LayerNode.group([routes, SessionProjector.node]), [
    [LLM.node, llm],
    [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true })],
  ])).live(
    `persists the switched deferral marker when the result arrives ${ordering} the tool call`,
    () => provideTmpdirInstance((dir) => Effect.gen(function* () {
      const session = yield* Session.Service
      const { handle } = yield* attempt(dir, claude)
      const messages = yield* session.messages({ sessionID: handle.message.sessionID })
      const held = messages.flatMap((message) => message.parts).find((part) => part.type === "tool" && part.callID === "held")
      expect(held).toMatchObject({ state: { status: "pending", input: { query: "held" }, metadata: { deferred } } })
    }), fixture(new URL("http://127.0.0.1:1"), claude)),
  )
}

for (const fault of ["none", "wrong variant", "wrong model", "depleted", "stale", "future", "redirect"] as const) {
  effectTest.live(`ChatGPT availability is ${fault === "none" ? "accepted for the exact fresh tuple" : `rejected for ${fault}`}`, () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      let redirected = 0
      const server = yield* serve((request) => {
        const url = new URL(request.url)
        if (url.pathname === "/redirected") redirected++
        if (fault === "redirect" && url.pathname !== "/redirected") return Response.redirect(new URL("/redirected", url))
        expect(request.method).toBe("GET")
        expect(request.body).toBeNull()
        expect(Object.fromEntries(url.searchParams)).toEqual({ provider: "chatgpt", model: wireChatgpt, variant: "high" })
        return Response.json({
          version: 1,
          provider: "chatgpt",
          model: fault === "wrong model" ? chatgpt.modelID : wireChatgpt,
          variant: fault === "wrong variant" ? "medium" : "high",
          available: true,
          routable_allotment: fault === "depleted" ? 0 : 1,
          observed_at: fault === "stale" ? now - 30_001 : fault === "future" ? now + 60_000 : now,
        })
      })
      const available = yield* MeridianRouting.probe({
        model: {
          providerID: chatgpt.providerID,
          api: { id: wireChatgpt, npm: "@ai-sdk/openai", url: new URL("/v1", server.url).href },
          variants: { portable: { reasoningEffort: "high" } },
        },
        variant: "portable",
      })
        .pipe(Effect.provideService(MeridianRouting.Trust, {
          chatgptAvailabilityURL: new URL("/profiles/route-availability", server.url).href,
          availabilityTimeoutMs: 60_000,
        }))
      expect(available).toBe(fault === "none" ? now + 30_000 : undefined)
      expect(redirected).toBe(0)
    }),
  )
}

for (const fault of ["none", "wrong provider", "redirect", "unregistered", "default"] as const) {
  effectTest.live(`Claude availability uses a private exact-route GET when ${fault}`, () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const paths: string[] = []
      const server = yield* serve((request) => {
        const url = new URL(request.url)
        paths.push(url.pathname)
        if (url.pathname === "/redirected") {
          return new Response(null, { status: 404 })
        }
        expect(url.pathname).toBe("/proxy/profiles/route-availability")
        expect(request.method).toBe("GET")
        expect(request.body).toBeNull()
        expect(request.headers.get("x-api-key")).toBe("probe-test-key")
        expect(Object.fromEntries(url.searchParams)).toEqual({ provider: "claude", model: wireClaude, variant: "high" })
        if (fault === "redirect") return Response.redirect(new URL("/redirected", url))
        return Response.json({
          version: 1, provider: fault === "wrong provider" ? "chatgpt" : "claude",
          model: wireClaude, variant: "high", available: true, routable_allotment: 1, observed_at: now,
        })
      })
      const available = yield* MeridianRouting.probe({
        provider: "claude",
        model: {
          providerID: claude.providerID,
          api: { id: wireClaude, npm: "@ai-sdk/anthropic", url: new URL("/proxy/v1", server.url).href },
          variants: { portable: { effort: "high" } },
        },
        variant: fault === "default" ? null : fault === "unregistered" ? "high" : "portable",
      }).pipe(Effect.provideService(MeridianRouting.Trust, {
        claudeInferenceURL: new URL("/proxy/v1/messages", server.url).href,
        chatgptAvailabilityURL: new URL("/proxy/profiles/route-availability", server.url).href,
        availabilityTimeoutMs: 60_000,
        availabilityAPIKey: "probe-test-key",
      }))
      expect(available).toBe(fault === "none" ? now + 30_000 : undefined)
      expect(paths).toEqual(fault === "unregistered" || fault === "default" ? [] : ["/proxy/profiles/route-availability"])
    }),
  )
}

for (const managed of [false, true]) it.live(`uses the Claude inference mount for readiness (managed proxy: ${managed})`, () =>
  Effect.gen(function* () {
    const requests: { path: string; key: string | null; query: Record<string, string> }[] = []
    const server = yield* serve((request) => {
      const url = new URL(request.url)
      requests.push({ path: url.pathname, key: request.headers.get("x-api-key"), query: Object.fromEntries(url.searchParams) })
      return Response.json({
        version: 1, provider: "claude", model: "claude-opus-5-5", variant: "high",
        available: true, routable_allotment: 1, observed_at: Date.now(),
      })
    })
    const moduleFile = path.join(yield* tmpdirScoped(), "policy.mjs")
    const origin = `http://meridian-proxy.localhost:${server.url.port}`
    const bases = {
      claudeBaseURL: new URL("/claude", server.url).href,
      chatgptBaseURL: new URL("/chatgpt", server.url).href,
      dataProxy: managed ? { version: 1, origin, inferencePaths: { "anthropic-meridian": "/messages" } } : undefined,
    }
    yield* Effect.promise(() => Bun.write(moduleFile, `export const readAutoSwitchMeridianTrust = () => (${JSON.stringify(bases)})`))
    const child = yield* Effect.acquireRelease(
      Effect.sync(() => Bun.spawn({
        cmd: [process.execPath, "--eval", `
          import { Effect } from "effect"
          import { MeridianRouting } from "./src/provider/meridian-routing"
          const model = {
              providerID: "anthropic-meridian",
              api: { id: "claude-opus-5-5", npm: "@ai-sdk/anthropic", url: ${JSON.stringify(managed ? origin : new URL("/claude/v1", server.url).href)} },
              variants: { high: { effort: "high" } },
          }
          const trust = await Effect.runPromise(MeridianRouting.resolvedTrust())
          const endpoint = MeridianRouting.transportFor(trust, model)?.endpoint.href
          if (endpoint !== ${JSON.stringify(managed ? `${origin}/messages` : new URL("/claude/v1/messages", server.url).href)}) process.exitCode = 1
          const result = await Effect.runPromise(MeridianRouting.probe({
            provider: "claude",
            model,
            variant: "high",
          }))
          if (result === undefined) process.exitCode = 1
        `],
        env: { VIBETERM_AUTO_SWITCH_POLICY_MODULE: moduleFile, MERIDIAN_API_KEY: "startup-probe-test-key" },
        stdout: "ignore",
      })),
      (child) => Effect.sync(() => { if (child.exitCode === null) child.kill() }),
    )
    expect(yield* Effect.promise(() => child.exited)).toBe(0)
    expect(requests).toEqual([{
      path: managed ? "/profiles/route-availability" : "/claude/profiles/route-availability", key: "startup-probe-test-key",
      query: { provider: "claude", model: "claude-opus-5-5", variant: "high" },
    }])
  }),
)

const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
const stages = [
  ["meridian.admit", 1],
  ["meridian.lock.session", 2.4],
  ["meridian.account", 1],
  ["meridian.upstream.connect", 1],
  ["meridian.upstream.headers", 3],
] as const
const serverTiming = [
  ...stages.map(([name, ms]) => `${name};dur=${ms}`),
  "meridian-info.total;dur=8.4",
  'meridian-info.attempts;desc="2"',
  "other;dur=1",
  "meridian.broken;dur=soon",
].join(", ")

function reply(text: string, speed?: string, last?: string) {
  return [
    { type: "message_start", message: { id: "msg_timing", type: "message", role: "assistant", model: wireClaude, content: [],
      usage: { input_tokens: 10, output_tokens: 0, ...(speed && { speed }) }, stop_reason: null } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 5, ...(last && { speed: last }) } },
    { type: "message_stop" },
  ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("")
}

const sse = (id: string) => ({ "content-type": "text/event-stream", "server-timing": serverTiming, "x-request-id": id })

/** The spans of the session whose model request carried `requestID`, as the process's busy log holds them. */
function logged(requestID: string) {
  return Effect.promise(() => new Promise<Busy.Finished[]>((resolve, reject) => {
    const log = Busy.stateFile().log
    const deadline = Date.now() + 5_000
    const poll = () => {
      const records = existsSync(log)
        ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Busy.Finished)
        : []
      const request = records.find((record) => record.name === "llm.request" && record.requestID === requestID)
      // A request finishes after everything under it, so once it is logged its children are too.
      if (request) return resolve(records.filter((record) => record.session === request.session))
      if (Date.now() > deadline) return reject(new Error(`the busy log never got request ${requestID}`))
      setTimeout(poll, 50)
    }
    poll()
  }))
}

function waitOf(records: Busy.Finished[], requestID: string) {
  const request = records.find((record) => record.name === "llm.request" && record.requestID === requestID)
  const wait = records.find((record) => record.name === "llm.wait" && record.parent === request?.id)
  if (!wait) throw new Error(`no llm.wait under request ${requestID}`)
  return { wait, under: records.filter((record) => record.parent === wait.id) }
}

function liveStage(requestID: string) {
  const session = Busy.snapshot().open.find((span) => span.name === "llm.request" && span.requestID === requestID)?.session
  return session ? Busy.stage(session) : undefined
}

// Reading the stored messages back needs them projected.
const projected = testEffect(LayerNode.compile(LayerNode.group([routes, SessionProjector.node]), [
  [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true })],
]))

for (const [name, header, comment, expected] of [
  ["the header", "messages=2;of=9;tokens=70", undefined, { messages: 2, of: 9, tokens: 70 }],
  ["the comment, which is final, over the header", "messages=2;of=9;tokens=70", "messages=5;of=9;tokens=90", { messages: 5, of: 9, tokens: 90 }],
  ["the comment alone", undefined, "messages=5;of=9", { messages: 5, of: 9 }],
  ["nothing when nothing was left out", undefined, undefined, undefined],
] as const) projected.live(`a step keeps what Meridian left out of its history: ${name}`, () =>
  Effect.gen(function* () {
    const server = yield* serve((request) => new Response(
      (comment ? `: meridian-history-omitted ${comment}\n\n` : "") + reply("answer"),
      { headers: { ...sse(request.headers.get("x-request-id") ?? ""), ...(header && { "x-meridian-history-omitted": header }) } },
    ))
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      const { handle, result } = yield* attempt(dir, claude)
      expect(result).toBe("continue")
      const stored = yield* Session.Service.use((sessions) => sessions.messages({ sessionID: handle.message.sessionID }))
      const step = stored.find((message) => message.info.role === "assistant")?.info
      expect(step?.role === "assistant" && step.historyOmitted).toEqual(expected)
    }), fixture(server.url, claude)).pipe(
      Effect.provideService(MeridianRouting.Trust, { claudeInferenceURL: new URL("/v1/messages", server.url).href }),
    )
  }),
)

projected.live("records Meridian's Server-Timing stages under the wait, and the request id never reaches model input", () =>
  Effect.gen(function* () {
    const ids: string[] = []
    const bodies: string[] = []
    const server = yield* serve(async (request) => {
      const id = request.headers.get("x-request-id") ?? ""
      ids.push(id)
      bodies.push(await request.text())
      expect(request.headers.get("x-meridian-route-refusal")).toBe("1")
      return new Response(reply("timed"), { headers: sse(id) })
    })
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      const first = yield* attempt(dir, claude)
      yield* attempt(dir, claude)
      expect(first.result).toBe("continue")
      expect(ids).toEqual([expect.stringMatching(uuid), expect.stringMatching(uuid)])
      expect(new Set(ids).size).toBe(2)
      expect(bodies[0]).toBe(bodies[1])
      for (const id of ids) expect(bodies.join("\n")).not.toContain(id)

      const sessions = yield* Session.Service
      const provider = yield* Provider.Service
      const stored = yield* sessions.messages({ sessionID: first.handle.message.sessionID })
      const assistant = stored.find((message) => message.info.role === "assistant")?.info
      expect(assistant?.role === "assistant" && assistant.meridianRequestIDs).toEqual([ids[0]])
      const model = yield* provider.getModel(claude.providerID, claude.modelID)
      const input = yield* Effect.promise(() => MessageV2.toModelMessages(stored, model))
      const stripped = yield* Effect.promise(() => MessageV2.toModelMessages(stored.map((message) =>
        message.info.role === "assistant" ? { ...message, info: { ...message.info, meridianRequestIDs: undefined } } : message), model))
      expect(JSON.stringify(input)).toBe(JSON.stringify(stripped))
      expect(JSON.stringify(input)).not.toContain(ids[0])

      const { wait, under } = waitOf(yield* logged(ids[0]), ids[0])
      expect(wait.detail).toBe("meridian answered · meridian-info.attempts=2")
      const laid = under.filter((record) => record.name.startsWith("meridian."))
      expect(laid.map((record) => record.name)).toEqual(stages.map(([name]) => name))
      laid.forEach((record, index) => {
        expect(Math.abs(record.end - record.start - stages[index][1])).toBeLessThanOrEqual(1)
        if (index > 0) expect(record.start).toBe(laid[index - 1].end)
      })
      expect(laid.at(-1)!.end).toBeLessThanOrEqual(wait.end)
      const total = under.find((record) => record.name === "meridian-info.total")
      expect(total && total.end - total.start).toBe(8)
      expect(under.some((record) => record.name === "other" || record.name === "meridian.broken")).toBe(false)
    }), fixture(server.url, claude)).pipe(
      Effect.provideService(MeridianRouting.Trust, { claudeInferenceURL: new URL("/v1/messages", server.url).href }),
    )
  }),
)

it.live("shows the wait as Meridian's while Meridian holds its headers", () =>
  Effect.gen(function* () {
    const arrived = Promise.withResolvers<string>()
    const release = Promise.withResolvers<void>()
    const server = yield* serve(async (request) => {
      const id = request.headers.get("x-request-id") ?? ""
      arrived.resolve(id)
      await release.promise
      return new Response(reply("held"), { headers: sse(id) })
    })
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      const fiber = yield* attempt(dir, claude).pipe(Effect.forkChild)
      const id = yield* Effect.promise(() => arrived.promise)
      expect(id).toMatch(uuid)
      const held = Date.now()
      expect(liveStage(id)?.path.slice(-2).map((node) => [node.name, node.detail])).toEqual([
        ["llm.request", `${claude.providerID}/${claude.modelID}`],
        ["llm.wait", "meridian"],
      ])
      const released = Date.now()
      release.resolve()
      expect((yield* Fiber.join(fiber)).result).toBe("continue")
      const { wait, under } = waitOf(yield* logged(id), id)
      expect(wait.end - wait.start).toBeGreaterThanOrEqual(released - held)
      const laid = under.filter((record) => record.name.startsWith("meridian."))
      expect(laid.map((record) => record.name)).toEqual(stages.map(([name]) => name))
      expect(laid.at(-1)!.end).toBeGreaterThanOrEqual(released)
    }), fixture(server.url, claude)).pipe(
      Effect.provideService(MeridianRouting.Trust, { claudeInferenceURL: new URL("/v1/messages", server.url).href }),
    )
  }),
)

it.live("splits the wait at Meridian's early headers: the rest is the model's", () =>
  Effect.gen(function* () {
    const release = Promise.withResolvers<void>()
    const ids: string[] = []
    const server = yield* serve((request) => {
      const id = request.headers.get("x-request-id") ?? ""
      ids.push(id)
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          // A comment line flushes the headers; it is no content event.
          controller.enqueue(new TextEncoder().encode(": headers\n\n"))
          await release.promise
          controller.enqueue(new TextEncoder().encode(reply("late")))
          controller.close()
        },
      })
      return new Response(body, { headers: sse(id) })
    })
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      const fiber = yield* attempt(dir, claude).pipe(Effect.forkChild)
      const id = yield* pollWithTimeout(Effect.sync(() => {
        const id = ids[0]
        return id && liveStage(id)?.path.at(-1)?.name === "llm.model" ? id : undefined
      }), "the wait never split at the headers")
      const split = Date.now()
      expect(liveStage(id)?.path.slice(-3).map((node) => [node.name, node.detail])).toEqual([
        ["llm.request", `${claude.providerID}/${claude.modelID}`],
        ["llm.wait", "meridian answered · meridian-info.attempts=2"],
        ["llm.model", undefined],
      ])
      const released = Date.now()
      release.resolve()
      expect((yield* Fiber.join(fiber)).result).toBe("continue")
      const { wait, under } = waitOf(yield* logged(id), id)
      const model = under.find((record) => record.name === "llm.model")
      const derived = under.find((record) => record.name === "llm.upstream.derived")
      if (!model || !derived) throw new Error(`missing llm.model or llm.upstream.derived: ${JSON.stringify(under)}`)
      expect(model.end - model.start).toBeGreaterThanOrEqual(released - split)
      expect(model.end).toBeLessThanOrEqual(wait.end)
      const sum = stages.reduce((total, [, ms]) => total + ms, 0)
      expect(derived.end - derived.start).toBeGreaterThanOrEqual(model.end - model.start - Math.ceil(sum) - 1)
      expect(derived.end - derived.start).toBeLessThanOrEqual(wait.end - wait.start)
    }), fixture(server.url, claude)).pipe(
      Effect.provideService(MeridianRouting.Trust, { claudeInferenceURL: new URL("/v1/messages", server.url).href }),
    )
  }),
)

projected.live("keeps a Claude stream flushed before the model on Meridian until its timing comment, then the rest is the model's", () =>
  Effect.gen(function* () {
    const started = Promise.withResolvers<void>()
    const content = Promise.withResolvers<void>()
    const ids: string[] = []
    const header = 'meridian.admit;dur=1, meridian.account;dur=1, meridian-info.flush;desc="before-upstream"'
    const comment = [
      ["meridian.queue", 2], ["meridian.lock.transcript", 3], ["meridian.sdk.spawn", 4], ["meridian.upstream.headers", 5],
    ] as const
    const server = yield* serve((request) => {
      const id = request.headers.get("x-request-id") ?? ""
      ids.push(id)
      const events = reply("streamed").split("\n\n").filter(Boolean).map((event) => `${event}\n\n`)
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (text: string) => controller.enqueue(new TextEncoder().encode(text))
          send(": keepalive\n\n")
          await started.promise
          send(`: meridian-server-timing ${comment.map(([name, ms]) => `${name};dur=${ms}`).join(", ")}, meridian-info.flush;desc="message-start"\n\n`)
          send(events[0])
          await content.promise
          for (const event of events.slice(1)) send(event)
          controller.close()
        },
      })
      return new Response(body, { headers: { "content-type": "text/event-stream", "server-timing": header, "x-request-id": id } })
    })
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      const fiber = yield* attempt(dir, claude).pipe(Effect.forkChild)
      const id = yield* pollWithTimeout(Effect.sync(() => {
        const id = ids[0]
        return id && liveStage(id)?.path.at(-1)?.detail === "meridian · meridian-info.flush=before-upstream" ? id : undefined
      }), "the flushed headers never reached the wait")
      expect(liveStage(id)?.path.at(-1)?.name).toBe("llm.wait")
      started.resolve()
      yield* pollWithTimeout(Effect.sync(() => (liveStage(id)?.path.at(-1)?.name === "llm.model" ? true : undefined)),
        "the timing comment never handed the wait to the model")
      expect(liveStage(id)?.path.at(-2)?.detail).toBe(
        "meridian answered · meridian-info.flush=before-upstream · meridian-info.flush=message-start")
      content.resolve()
      const done = yield* Fiber.join(fiber)
      expect(done.result).toBe("continue")
      const sessions = yield* Session.Service
      const parts = (yield* sessions.messages({ sessionID: done.handle.message.sessionID })).flatMap((message) => message.parts)
      expect(parts.filter((part) => part.type === "text").map((part) => part.type === "text" && part.text)).toEqual(["streamed"])

      const { wait, under } = waitOf(yield* logged(id), id)
      const laid = under.filter((record) => record.name.startsWith("meridian."))
      expect(laid.map((record) => record.name)).toEqual([
        "meridian.admit", "meridian.account", ...comment.map(([name]) => name),
      ])
      const fromComment = laid.slice(2)
      fromComment.forEach((record, index) => {
        expect(Math.abs(record.end - record.start - comment[index][1])).toBeLessThanOrEqual(1)
        if (index > 0) expect(record.start).toBe(fromComment[index - 1].end)
      })
      const model = under.find((record) => record.name === "llm.model")
      const derived = under.find((record) => record.name === "llm.upstream.derived")
      if (!model || !derived) throw new Error(`missing llm.model or llm.upstream.derived: ${JSON.stringify(under)}`)
      expect(model.start).toBeGreaterThanOrEqual(fromComment.at(-1)!.end)
      const sum = 2 + comment.reduce((total, [, ms]) => total + ms, 0)
      expect(derived.end - derived.start).toBeLessThanOrEqual(wait.end - wait.start - sum + 1)
    }), fixture(server.url, claude)).pipe(
      Effect.provideService(MeridianRouting.Trust, { claudeInferenceURL: new URL("/v1/messages", server.url).href }),
    )
  }),
)

projected.live("lays out header and comment stages without overlap when the headers arrive with the first comment", () =>
  Effect.gen(function* () {
    const started = Promise.withResolvers<void>()
    const content = Promise.withResolvers<void>()
    const ids: string[] = []
    const header = [["meridian.lock.session-xproc", 17.5], ["meridian.account", 1], ["meridian.proxy", 203.6]] as const
    const early = [["meridian.lock.transcript", 108.2], ["meridian.lock.process-gate", 58.1], ["meridian.sdk.spawn", 40]] as const
    const timing = (entries: readonly (readonly [string, number])[]) => entries.map(([name, ms]) => `${name};dur=${ms}`).join(", ")
    const server = yield* serve((request) => {
      const id = request.headers.get("x-request-id") ?? ""
      ids.push(id)
      const events = reply("held").split("\n\n").filter(Boolean).map((event) => `${event}\n\n`)
      // Bun sends a stream's headers with its first chunk, as Vibeterm's Meridian proxy does: they reach opencode
      // together with the upstream-start comment.
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (text: string) => controller.enqueue(new TextEncoder().encode(text))
          await started.promise
          send(`: meridian-server-timing ${timing(early)}, meridian-info.flush;desc="upstream-start"\n\n`)
          await content.promise
          send(`: meridian-server-timing meridian.upstream.headers;dur=5, meridian-info.flush;desc="message-start"\n\n`)
          for (const event of events) send(event)
          controller.close()
        },
      })
      return new Response(body, {
        headers: {
          "content-type": "text/event-stream",
          "server-timing": `${timing(header)}, meridian-info.flush;desc="before-upstream"`,
          "x-request-id": id,
        },
      })
    })
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      const fiber = yield* attempt(dir, claude).pipe(Effect.forkChild)
      const id = yield* pollWithTimeout(Effect.sync(() => ids[0]), "the request never reached the server")
      started.resolve()
      yield* pollWithTimeout(Effect.sync(() => (liveStage(id)?.path.at(-1)?.name === "llm.model" ? true : undefined)),
        "the upstream-start comment never handed the wait to the model")
      content.resolve()
      expect((yield* Fiber.join(fiber)).result).toBe("continue")
      const { under } = waitOf(yield* logged(id), id)
      const laid = under.filter((record) => record.name.startsWith("meridian.")).toSorted((a, b) => a.start - b.start)
      expect(laid.map((record) => record.name)).toEqual([...header, ...early, ["meridian.upstream.headers"]].map(([name]) => name))
      // Stages never overlap; the header's batch ends exactly where the comment's begins, though both arrived together.
      laid.slice(1).forEach((record, index) => expect(record.start).toBeGreaterThanOrEqual(laid[index].end))
      laid.slice(1, -1).forEach((record, index) => expect(record.start).toBe(laid[index].end))
    }), fixture(server.url, claude)).pipe(
      Effect.provideService(MeridianRouting.Trust, { claudeInferenceURL: new URL("/v1/messages", server.url).href }),
    )
  }),
)

projected.live("a fast mode step is priced as the speed its answer proves, and names the model only when it says", () =>
  Effect.gen(function* () {
    const asked: unknown[] = []
    const answers = ["standard", "fast", undefined, "fast", "standard"]
    const server = yield* serve(async (request) => {
      const body = (await request.json()) as { model: string; speed?: string }
      asked.push([body.model, body.speed])
      return new Response(reply("ok", answers[asked.length - 1]), { headers: sse(request.headers.get("x-request-id") ?? "") })
    })
    const fast = { providerID: claude.providerID, modelID: ModelV2.ID.make("claude-opus-4-8-fast") }
    const regular = ModelV2.ID.make("claude-opus-4-8")
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const model = yield* (yield* Provider.Service).getModel(fast.providerID, fast.modelID)
      const price = (cost: { input: number; output: number }) => (10 * cost.input + 5 * cost.output) / 1_000_000
      const usd = { fast: price({ input: 10, output: 50 }), regular: price({ input: 5, output: 25 }) }
      const check = Effect.fnUntraced(function* (sessionID: Session.Info["id"], steps: { ran?: ModelV2.ID; cost: number }[]) {
        const stored = (yield* sessions.messages({ sessionID })).find((item) => item.info.role === "assistant")
        const finished = stored?.parts.flatMap((part) => (part.type === "step-finish" ? [part] : [])) ?? []
        expect(finished.map((part) => part.effectiveModelID)).toEqual(steps.map((step) => step.ran))
        finished.forEach((part, index) => expect(part.cost).toBeCloseTo(steps[index].cost, 10))
        if (stored?.info.role !== "assistant") throw new Error("the answer was not stored")
        const total = steps.reduce((sum, step) => sum + step.cost, 0)
        expect(stored.info.modelID).toBe(fast.modelID)
        expect(stored.info.effectiveModelID).toBe(steps.at(-1)?.ran)
        expect(stored.info.cost).toBeCloseTo(total, 10)
        expect((yield* sessions.get(sessionID)).cost).toBeCloseTo(total, 10)
      })
      for (const step of [{ ran: regular, cost: usd.regular }, { ran: fast.modelID, cost: usd.fast }, { cost: usd.regular }]) {
        const { handle } = yield* attempt(dir, fast)
        yield* check(handle.message.sessionID, [step])
      }

      // Two steps in one message, as a summary written in parts has: each at its own price, the message names the last.
      const { handle, input } = yield* attempt(dir, fast)
      yield* handle.process(input)
      const steps = [{ ran: fast.modelID, cost: usd.fast }, { ran: regular, cost: usd.regular }]
      yield* check(handle.message.sessionID, steps)
      const copy = yield* sessions.fork({ sessionID: handle.message.sessionID })
      const copied = (yield* sessions.messages({ sessionID: copy.id })).find((item) => item.info.role === "assistant")
      expect(copied?.info).toMatchObject({ modelID: fast.modelID, effectiveModelID: regular })
      expect(copied?.parts.flatMap((part) => (part.type === "step-finish" ? [part.effectiveModelID] : []))).toEqual([fast.modelID, regular])
      expect(asked).toEqual(answers.map(() => [regular, "fast"]))
      expect(model.standard?.id).toBe(regular)
    }), { config: {
      enabled_providers: [fast.providerID],
      provider: { [fast.providerID]: { options: { baseURL: new URL("/v1", server.url).href, apiKey: "test-only" }, whitelist: [fast.modelID] } },
    } })
  }), 30_000)

const native = testEffect(LayerNode.compile(LayerNode.group([routes, SessionProjector.node]), [
  [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true, experimentalNativeLlm: true })],
]))

native.live("the native route leaves fast mode to the AI SDK, which sends the speed and reads it from the last usage too", () =>
  Effect.gen(function* () {
    const asked: unknown[] = []
    const server = yield* serve(async (request) => {
      asked.push(((await request.json()) as { speed?: string }).speed)
      return new Response(reply("ok", undefined, "standard"), { headers: sse(request.headers.get("x-request-id") ?? "") })
    })
    const fast = { providerID: ProviderV2.ID.anthropic, modelID: ModelV2.ID.make("claude-opus-4-8-fast") }
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      const { handle } = yield* attempt(dir, fast)
      // The variant every attempt asks for, on a model without a regular partner.
      yield* attempt(dir, { providerID: fast.providerID, modelID: ModelV2.ID.make("claude-alias") })
      expect(asked).toEqual(["fast", "fast"])
      expect(handle.message.effectiveModelID).toBe(ModelV2.ID.make("claude-opus-4-8"))
    }), { config: {
      enabled_providers: [fast.providerID],
      provider: { [fast.providerID]: {
        options: { baseURL: new URL("/v1", server.url).href, apiKey: "test-only" },
        models: { "claude-alias": { id: wireClaude, name: "Alias", limit: { context: 100_000, output: 10_000 }, variants: { high: { speed: "fast" } } } },
      } },
    } })
  }), 30_000)

it.live("keeps the first send's stages when the SDK resends within one attempt", () =>
  Effect.gen(function* () {
    const ids: string[] = []
    const server = yield* serve((request) => {
      const id = request.headers.get("x-request-id") ?? ""
      ids.push(id)
      if (ids.length === 1)
        return Response.json({ type: "error", error: { type: "api_error", message: "try again" } }, {
          status: 503,
          headers: { "server-timing": "meridian.admit;dur=3, meridian.account;dur=4", "retry-after-ms": "1", "x-request-id": id },
        })
      return new Response(reply("resent"), {
        headers: { "content-type": "text/event-stream", "server-timing": "meridian.queue;dur=5", "x-request-id": id },
      })
    })
    yield* provideTmpdirInstance((dir) => Effect.gen(function* () {
      expect((yield* attempt(dir, claude, { retries: 1 })).result).toBe("continue")
      expect(ids).toEqual([expect.stringMatching(uuid), ids[0]])
      const { under } = waitOf(yield* logged(ids[0]), ids[0])
      const laid = under.filter((record) => record.name.startsWith("meridian."))
      expect(laid.map((record) => record.name)).toEqual(["meridian.admit", "meridian.account", "meridian.queue"])
    }), fixture(server.url, claude)).pipe(
      Effect.provideService(MeridianRouting.Trust, { claudeInferenceURL: new URL("/v1/messages", server.url).href }),
    )
  }),
)
