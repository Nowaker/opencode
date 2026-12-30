import { describe, expect } from "bun:test"
import { LLM } from "@opencode-ai/llm"
import { DateTime, Effect, Layer } from "effect"
import { Headers } from "effect/unstable/http"
import { Catalog } from "@opencode-ai/core/catalog"
import { Config } from "@opencode-ai/core/config"
import { SecretReferenceError } from "@opencode-ai/core/config/secret"
import { Integration } from "@opencode-ai/core/integration"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ProjectV2 } from "@opencode-ai/core/project"
import { SessionRunnerModel } from "@opencode-ai/core/session/runner/model"
import { SessionV2 } from "@opencode-ai/core/session"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { it } from "./lib/effect"

const catalogModel = ModelV2.Info.make({
  id: ModelV2.ID.make("test-model"),
  providerID: ProviderV2.ID.make("test-provider"),
  name: "Test model",
  api: {
    id: ModelV2.ID.make("api-test-model"),
    type: "aisdk",
    package: "@ai-sdk/openai-compatible",
    url: "https://compatible.example/v1",
    settings: { apiKey: "{secret:settings-key}" },
  },
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  request: {
    headers: { "x-plain": "1", "x-token": "Bearer {secret:token}", "x-untrusted": "{secret:untrusted}" },
    body: {},
  },
  variants: [],
  time: { released: 0 },
  cost: [],
  status: "active",
  enabled: true,
  limit: { context: 100, output: 20 },
})

const session = SessionV2.Info.make({
  id: SessionV2.ID.make("ses_model_secret"),
  projectID: ProjectV2.ID.global,
  title: "test",
  model: { id: catalogModel.id, providerID: catalogModel.providerID },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
  location: { directory: AbsolutePath.make("/project") },
})

const catalog = Layer.succeed(
  Catalog.Service,
  Catalog.Service.of({
    transform: () => Effect.die("unused Catalog.transform"),
    reload: () => Effect.void,
    snapshot: () => Effect.die("unused Catalog.snapshot"),
    provider: {
      get: () => Effect.succeed(undefined),
      all: () => Effect.succeed([]),
      available: () => Effect.succeed([]),
    },
    model: {
      get: () => Effect.succeed(catalogModel),
      all: () => Effect.succeed([catalogModel]),
      available: () => Effect.succeed([catalogModel]),
      default: () => Effect.succeed(undefined),
      small: () => Effect.succeed(undefined),
    },
  }),
)

const integrations = Layer.succeed(
  Integration.Service,
  Integration.Service.of({
    transform: () => Effect.die("unused Integration.transform"),
    reload: () => Effect.void,
    get: () => Effect.succeed(undefined),
    list: () => Effect.succeed([]),
    connection: {
      active: () => Effect.succeed(undefined),
      resolve: () => Effect.die("unused Integration.connection.resolve"),
      key: () => Effect.die("unused Integration.connection.key"),
      oauth: () => Effect.die("unused Integration.connection.oauth"),
      update: () => Effect.die("unused Integration.connection.update"),
      remove: () => Effect.die("unused Integration.connection.remove"),
    },
    attempt: {
      status: () => Effect.die("unused Integration.attempt.status"),
      complete: () => Effect.die("unused Integration.attempt.complete"),
      cancel: () => Effect.die("unused Integration.attempt.cancel"),
    },
  }),
)

const resolveWith = (providerSecret: NonNullable<Config.Interface["providerSecret"]>) =>
  Effect.gen(function* () {
    const models = yield* SessionRunnerModel.Service
    return yield* models.resolve(session)
  }).pipe(
    Effect.provide(
      SessionRunnerModel.locationLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            catalog,
            integrations,
            Layer.succeed(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]), providerSecret })),
          ),
        ),
      ),
    ),
  )

describe("SessionRunnerModel native secret references", () => {
  it.effect("sends resolved trusted credentials and drops references config does not resolve", () =>
    Effect.gen(function* () {
      const calls: string[] = []
      const resolved = yield* resolveWith((input) => {
        calls.push(`${input.group}.${input.key}=${input.value}`)
        if (input.value === "Bearer {secret:token}") return Effect.succeed("Bearer token-secret")
        if (input.value === "{secret:settings-key}") return Effect.succeed("settings-secret")
        return Effect.succeed(undefined)
      })
      const headers = yield* resolved.route.auth.apply({
        request: LLM.request({ model: resolved, prompt: "Hello" }),
        method: "POST",
        url: "https://compatible.example/v1/chat/completions",
        body: "{}",
        headers: Headers.empty,
      })

      expect(resolved.route.defaults.headers).toEqual({ "x-plain": "1", "x-token": "Bearer token-secret" })
      expect(headers.authorization).toBe("Bearer settings-secret")
      expect(calls.toSorted()).toEqual([
        "headers.x-token=Bearer {secret:token}",
        "headers.x-untrusted={secret:untrusted}",
        "settings.apiKey={secret:settings-key}",
      ])
      expect(JSON.stringify(catalogModel)).toContain("{secret:settings-key}")
    }),
  )

  it.effect("fails only this model resolution when the resolver fails", () =>
    Effect.gen(function* () {
      const failure = yield* resolveWith((input) =>
        input.group === "settings"
          ? Effect.fail(new SecretReferenceError("providers.test-provider.api.settings.apiKey", "unavailable"))
          : Effect.succeed(undefined),
      ).pipe(Effect.flip)

      expect(failure).toBeInstanceOf(Integration.AuthorizationError)
    }),
  )
})
