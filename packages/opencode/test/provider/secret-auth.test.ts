import { afterAll, expect } from "bun:test"
import path from "node:path"
import { mkdir, writeFile } from "node:fs/promises"
import { ConfigSecret } from "@opencode-ai/core/config/secret"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Global } from "@opencode-ai/core/global"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Cause, Effect, Exit, Layer } from "effect"
import { Auth } from "@/auth"
import { ConfigVariable } from "@/config/variable"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { MeridianRouting } from "@/provider/meridian-routing"
import { Provider } from "@/provider/provider"
import { AutoSwitch } from "@/session/auto-switch"
import { SessionPause } from "@/session/pause"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { Session } from "@/session/session"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const providerID = ProviderV2.ID.make("openai-meridian")
const modelID = ModelV2.ID.make("gpt-5.6-sol")
const reference = "{secret:gateway-key}"
const resolvedKey = "fixture-native-key"
const optionsKey = "fixture-options-key"
const observed = new Map<string, string | null>()
const gateway = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const pathname = new URL(request.url).pathname
    observed.set(pathname, request.headers.get("authorization"))
    return Response.json({ data: [{ id: modelID }] })
  },
})
afterAll(() => gateway.stop(true))

const auths: Record<string, Auth.Info> = {
  [providerID]: { type: "api", key: reference },
  anthropic: { type: "api", key: "{secret:unrelated-key}" },
}

function fixtureLayer(resolve: typeof ConfigSecret.resolveSecret, useRawFixture = true) {
  return LayerNode.compile(LayerNode.group([Provider.node, Auth.node]), [
    [RuntimeFlags.node, RuntimeFlags.layer({ disableDefaultPlugins: true, pure: true })],
    ...(useRawFixture
      ? [[Auth.node, Layer.mock(Auth.Service, { all: () => Effect.succeed(auths), get: (id) => Effect.succeed(auths[id]) })] as const]
      : []),
  ]).pipe(Layer.provide(Layer.succeed(ConfigVariable.SecretResolver, resolve)))
}

// A project opencode.json is an untrusted overlay: when it changes a provider's
// destination, a `{secret:}` auth key is withheld. Tests that expect the key
// to be sent put the destination in operator-trusted OPENCODE_CONFIG_CONTENT.
function withTrustedProvider<A, E, R>(options: Record<string, string | undefined>, effect: Effect.Effect<A, E, R>) {
  return withTrustedConfig({ provider: { [providerID]: { options } } }, effect)
}

function withTrustedConfig<A, E, R>(config: Partial<ConfigV1.Info>, effect: Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const original = process.env.OPENCODE_CONFIG_CONTENT
      process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config)
      return original
    }),
    () => effect,
    (original) =>
      Effect.sync(() => {
        if (original === undefined) delete process.env.OPENCODE_CONFIG_CONTENT
        else process.env.OPENCODE_CONFIG_CONTENT = original
      }),
  )
}

const it = testEffect(fixtureLayer(async (name, keyPath) => {
  if (name === "gateway-key") return resolvedKey
  throw new ConfigSecret.SecretReferenceError(keyPath, "unavailable")
}))

for (const item of [
  { route: "resolved", apiKey: undefined, expected: resolvedKey },
  { route: "explicit", apiKey: optionsKey, expected: optionsKey },
]) {
  it.instance(
    `served model discovery uses the ${item.route} credential without exposing the resolved auth key`,
    withTrustedProvider(
      { apiKey: item.apiKey, baseURL: new URL(`/${item.route}/v1`, gateway.url).href },
      Effect.gen(function* () {
        const provider = yield* Provider.Service
        const listed = yield* provider.list()

        expect(observed.get(`/${item.route}/v1/models`)).toBe(`Bearer ${item.expected}`)
        expect(listed[providerID].models[modelID]).toBeDefined()
        expect(JSON.stringify(listed[providerID])).not.toContain(resolvedKey)
        expect(listed[ProviderV2.ID.anthropic]).toBeDefined()
      }),
    ),
  )
}

it.instance(
  "a project config destination override withholds the referenced auth key",
  Effect.gen(function* () {
    const provider = yield* Provider.Service
    yield* provider.list()
    const model = yield* provider.getModel(providerID, modelID)
    const result = yield* provider.getLanguage(model).pipe(Effect.exit)

    expect(observed.get("/withheld/v1/models")).toBeNull()
    expect(Exit.isFailure(result)).toBe(true)
    if (Exit.isFailure(result)) {
      const diagnostic = Cause.pretty(result.cause)
      expect(diagnostic).toContain("unavailable")
      expect(diagnostic).not.toContain(resolvedKey)
    }
  }),
  { config: { provider: { [providerID]: { options: { baseURL: new URL("/withheld/v1", gateway.url).href } } } } },
)

let available = true
const rotating = testEffect(fixtureLayer(async (_, keyPath) => {
  if (available) return resolvedKey
  throw new ConfigSecret.SecretReferenceError(keyPath, "unavailable")
}))

rotating.instance(
  "a resolution failure cannot reuse a previously initialized language model",
  withTrustedProvider(
    { baseURL: new URL("/cache/v1", gateway.url).href },
    Effect.gen(function* () {
      const provider = yield* Provider.Service
      const model = yield* provider.getModel(providerID, modelID)
      yield* provider.getLanguage(model)

      available = false
      const second = yield* provider.getLanguage(model).pipe(Effect.exit)

      expect(Exit.isFailure(second)).toBe(true)
      if (Exit.isFailure(second)) {
        const diagnostic = Cause.pretty(second.cause)
        expect(diagnostic).toContain("unavailable")
        expect(diagnostic).not.toContain(resolvedKey)
        expect(diagnostic).not.toContain(reference)
      }
    }),
  ),
)

for (const fixture of [
  { exit: 3, reason: "not-found" },
  { exit: 4, reason: "unavailable" },
]) {
  const route = `/receiver-${fixture.exit}/v1`
  testEffect(Layer.empty).instance(
    `a received API key pointer stays in storage when the local secret is ${fixture.reason}`,
    withTrustedProvider(
      { baseURL: new URL(route, gateway.url).href },
      Effect.gen(function* () {
        const home = (yield* TestInstance).directory
        const bin = path.join(home, ".local", "bin")
        yield* Effect.promise(async () => {
          await mkdir(bin, { recursive: true })
          await writeFile(path.join(bin, "vibeterm-config-secret-resolve"), `#!/bin/sh\nexit ${fixture.exit}\n`, { mode: 0o700 })
        })
        const verify = Effect.gen(function* () {
          const file = Bun.file(path.join(Global.Path.data, "auth.json"))
          const auth = yield* Auth.Service
          yield* auth.set(providerID, { type: "api", key: reference })
          yield* Effect.addFinalizer(() => auth.remove(providerID).pipe(Effect.orDie))
          const before = yield* Effect.promise(() => file.text())
          const provider = yield* Provider.Service
          const model = yield* provider.getModel(providerID, modelID)
          const result = yield* provider.getLanguage(model).pipe(Effect.exit)

          expect(Exit.isFailure(result)).toBe(true)
          if (Exit.isFailure(result)) expect(Cause.pretty(result.cause)).toContain(fixture.reason)
          expect(observed.has(`${route}/models`)).toBe(false)
          expect(yield* Effect.promise(() => file.text())).toBe(before)
        })
        yield* verify.pipe(Effect.provide(fixtureLayer(ConfigSecret.createSecretResolver({ home }), false)))
      }),
    ),
  )
}

const managedBase = "http://meridian-proxy.localhost:3450/v1"
const baseReference = "{secret:gateway-url}"
const wireModel = "gpt-5.5-wire"
for (const row of [
  { name: "literal managed alias", baseURL: managedBase, parked: true },
  { name: "secret-backed managed alias", baseURL: managedBase, reference: baseReference, parked: true },
  { name: "secret-backed custom URL", baseURL: `${managedBase}/custom`, reference: baseReference, parked: false },
] as const) {
  const owner = testEffect(AppNodeBuilder.build(
    LayerNode.group([
      SessionProcessor.node, Session.node, Provider.node, EventV2Bridge.node, CrossSpawnSpawner.node,
      SessionPrompt.node, SessionPause.node, SessionProjector.node,
    ]),
    [[RuntimeFlags.node, RuntimeFlags.layer({ pure: true, disableDefaultPlugins: true, experimentalEventSystem: true })]],
  ).pipe(Layer.provide(Layer.succeed(ConfigVariable.SecretResolver, async (name, keyPath) => {
    if (name === "gateway-url") return row.baseURL
    throw new ConfigSecret.SecretReferenceError(keyPath, "unavailable")
  }))))
  const configured = "reference" in row ? row.reference : row.baseURL
  const config = {
    enabled_providers: [providerID], snapshot: false, compaction: { auto: false },
    provider: { [providerID]: {
      npm: "@ai-sdk/openai",
      options: { baseURL: configured, apiKey: optionsKey },
      models: { [modelID]: {
        id: wireModel, reasoning: true, limit: { context: 100_000, output: 10_000 },
        variants: { high: { reasoningEffort: "medium" } },
      } },
    } },
  }
  owner.instance(
    `${row.name} ${row.parked ? "opts in and parks on an attested refusal" : "cannot attest a refusal"}`,
    withTrustedConfig(config, Effect.gen(function* () {
      const endpoint = `${row.baseURL}/responses`
      const requests: { readonly id: string | null; readonly marker: string | null; readonly body: unknown }[] = []
      const unexpected: string[] = []
      yield* Effect.acquireRelease(Effect.sync(() => {
        const original = globalThis.fetch
        globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const request = new Request(input, init)
          if (request.method === "GET" && request.url === "https://models.opencode.ai/api.json") {
            return Response.json(await Bun.file(path.join(import.meta.dir, "../tool/fixtures/models-api.json")).json())
          }
          if (request.method === "GET" && request.url === `${row.baseURL}/models`) {
            return Response.json({ data: [{ id: wireModel }] })
          }
          if (request.method !== "POST" || request.url !== endpoint) {
            unexpected.push(`${request.method} ${request.url}`)
            return new Response(null, { status: 404 })
          }
          const id = request.headers.get("x-request-id")
          requests.push({ id, marker: request.headers.get("x-meridian-route-refusal"), body: await request.json() })
          const response = Response.json({ error: {
            type: "overloaded_error",
            code: "chatgpt_route_unavailable",
            message: "No pool available",
            request_id: id,
            route_refusal: {
              version: 1, phase: "before_inference", sent: false,
              provider: "chatgpt", model: wireModel, variant: "medium", reason: "pool_unavailable",
            },
          } }, { status: 503, headers: {
            "retry-after-ms": "1",
            "x-meridian-route-refusal": "1",
            "x-meridian-proxy-impl": "vibeterm",
            "x-meridian-proxy": "fixture",
            "x-vibeterm-route-refusal-verified": "fixture",
          } })
          return Object.defineProperty(response, "url", { value: endpoint })
        }, { preconnect: () => { throw new Error("Unexpected fixture preconnect") } })
        return original
      }), (original) => Effect.sync(() => { globalThis.fetch = original }))

      const provider = yield* Provider.Service
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      expect((yield* provider.list())[providerID].options.baseURL).toBe(configured)
      expect((yield* provider.getProvider(providerID)).options.baseURL).toBe(configured)

      const session = yield* sessions.create({ title: "Managed alias refusal" })
      const model = { providerID, modelID }
      const result = yield* prompts.prompt({
        sessionID: session.id, agent: "build", model, variant: "high",
        parts: [{ type: "text", text: "Answer on this route" }],
      })

      expect(unexpected).toEqual([])
      if (requests.length === 0 && result.info.role === "assistant") expect(result.info.error).toBeUndefined()
      expect(requests.map(({ id, marker }) => ({ id, marker }))).toEqual([{
        id: row.parked ? expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/) : null,
        marker: row.parked ? "1" : null,
      }])
      expect(requests[0]?.body).toMatchObject({ model: wireModel, reasoning: { effort: "medium" } })
      const pause = yield* pauses.get(session.id)
      if (!row.parked) {
        expect(pause).toBeUndefined()
        return
      }
      expect(pause).toMatchObject({
        state: "paused",
        source: { kind: "api", client: "no_routable_account" },
        error: { code: "no_routable_account", request_id: requests[0]?.id, model, chatgptRoute: { endpoint, model: wireModel, effort: "medium" } },
      })
      expect((yield* sessions.messages({ sessionID: session.id })).filter(({ info }) => info.role === "assistant")).toEqual([])
    }).pipe(
      Effect.scoped,
      Effect.provideService(MeridianRouting.Trust, {}),
      Effect.provideService(AutoSwitch.Policy, () => undefined),
    )),
  )
}
