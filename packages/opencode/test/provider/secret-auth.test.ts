import { afterAll, expect } from "bun:test"
import path from "node:path"
import { mkdir, writeFile } from "node:fs/promises"
import { ConfigSecret } from "@opencode-ai/core/config/secret"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Global } from "@opencode-ai/core/global"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Cause, Effect, Exit, Layer } from "effect"
import { Auth } from "@/auth"
import { ConfigVariable } from "@/config/variable"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Provider } from "@/provider/provider"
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
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const original = process.env.OPENCODE_CONFIG_CONTENT
      process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ provider: { [providerID]: { options } } })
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
