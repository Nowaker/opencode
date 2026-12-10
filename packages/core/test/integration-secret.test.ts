import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Bus } from "@opencode/core/bus"
import { ConfigSecret } from "@opencode/core/config/secret"
import { Credential } from "@opencode/core/credential"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Integration } from "@opencode/core/integration"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { testEffect } from "./lib/effect"

const calls: string[] = []
const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Integration.node, Credential.node, Bus.node])).pipe(
    Layer.provide(
      Layer.succeed(ConfigSecret.Resolver, async (name, keyPath) => {
        calls.push(`${name}@${keyPath}`)
        if (name === "broken") throw new ConfigSecret.SecretReferenceError(keyPath, "not-found")
        return `resolved-${name}`
      }),
    ),
  ),
)

/** Stores a key credential and returns its active connection. */
const stored = (integration: string, key: string) =>
  Effect.gen(function* () {
    calls.length = 0
    const credentials = yield* Credential.Service
    const integrations = yield* Integration.Service
    const id = Integration.ID.make(integration)
    yield* credentials.create({ integrationID: id, value: Credential.Key.make({ type: "key", key }) })
    const connection = yield* integrations.connection.active(id)
    if (!connection) throw new Error("expected an active connection")
    return { id, connection, credentials, integrations }
  })

describe("Integration native secret references", () => {
  it.effect("resolves a stored key reference at use and keeps the stored row as written", () =>
    Effect.gen(function* () {
      const test = yield* stored("secret-resolved", "{secret:legacy-key}")

      expect(yield* test.integrations.connection.resolve(test.connection)).toEqual(
        Credential.Key.make({ type: "key", key: "resolved-legacy-key" }),
      )
      expect(calls).toEqual(["legacy-key@credential.secret-resolved.key"])
      expect((yield* test.credentials.list(test.id)).map((credential) => credential.value)).toEqual([
        Credential.Key.make({ type: "key", key: "{secret:legacy-key}" }),
      ])
    }),
  )

  it.effect("withholds a stored key reference from a provider whose destination a lower-trust config moved", () =>
    Effect.gen(function* () {
      const test = yield* stored("secret-withheld", "{secret:legacy-key}")

      expect(
        yield* test.integrations.connection.resolve(test.connection, { path: "/project/opencode.json" }),
      ).toBeUndefined()
      expect(calls).toEqual([])
    }),
  )

  it.effect("returns a plain stored key unchanged without calling the resolver", () =>
    Effect.gen(function* () {
      const test = yield* stored("secret-plain", "plain-key")

      expect(yield* test.integrations.connection.resolve(test.connection)).toEqual(
        Credential.Key.make({ type: "key", key: "plain-key" }),
      )
      expect(calls).toEqual([])
    }),
  )

  it.effect("fails only the resolution when the resolver fails", () =>
    Effect.gen(function* () {
      const test = yield* stored("secret-broken", "{secret:broken}")

      const failure = yield* test.integrations.connection.resolve(test.connection).pipe(Effect.flip)

      expect(failure).toBeInstanceOf(Integration.AuthorizationError)
    }),
  )
})
