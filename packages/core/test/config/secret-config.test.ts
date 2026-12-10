import path from "path"
import fs from "fs/promises"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Config } from "@opencode-ai/core/config"
import { SecretReferenceError } from "@opencode-ai/core/config/secret"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Global } from "@opencode-ai/core/global"
import { Location } from "@opencode-ai/core/location"
import { Policy } from "@opencode-ai/core/policy"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { location } from "../fixture/location"
import { tmpdir } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.empty)

const api = { type: "aisdk", package: "@ai-sdk/openai", url: "https://api.example/v1", settings: {} }
const header = { id: "example", group: "headers", key: "Authorization", value: "Bearer {secret:example-key}" } as const

type Files = { readonly global?: unknown; readonly project?: unknown }

/** Loads a global and a project config and records every resolver call the Config layer makes. */
function withConfig<A, E>(files: Files, body: (config: Config.Interface, calls: string[][]) => Effect.Effect<A, E>) {
  return Effect.acquireRelease(
    Effect.promise(() => tmpdir()),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  ).pipe(
    Effect.flatMap((tmp) =>
      Effect.gen(function* () {
        const globalDirectory = path.join(tmp.path, "global")
        yield* Effect.promise(async () => {
          await fs.mkdir(globalDirectory)
          if (files.global)
            await fs.writeFile(path.join(globalDirectory, "opencode.json"), JSON.stringify(files.global))
          if (files.project) await fs.writeFile(path.join(tmp.path, "opencode.json"), JSON.stringify(files.project))
        })
        const calls: string[][] = []
        const resolver = async (name: string, keyPath: string) => {
          calls.push([name, keyPath])
          if (name === "broken") throw new SecretReferenceError(keyPath, "not-found")
          return `resolved-${name}`
        }
        const layer = AppNodeBuilder.build(LayerNode.group([Config.node, Policy.node]), [
          [
            Location.node,
            Layer.succeed(
              Location.Service,
              Location.Service.of(
                location(
                  { directory: AbsolutePath.make(tmp.path) },
                  { projectDirectory: AbsolutePath.make(tmp.path) },
                ),
              ),
            ),
          ],
          [Global.node, Global.layerWith({ config: globalDirectory })],
        ])
        return yield* Effect.gen(function* () {
          const config = yield* Config.Service
          return yield* body(config, calls)
        }).pipe(Effect.provide(layer), Effect.provideService(Config.SecretResolver, resolver))
      }),
    ),
  )
}

type SecretInput = Parameters<NonNullable<Config.Interface["providerSecret"]>>[0]

const providerSecret = (config: Config.Interface, input: SecretInput) =>
  config.providerSecret ? config.providerSecret(input) : Effect.die("providerSecret missing")

describe("Config native secret references", () => {
  it.live("keeps references raw in entries and resolves the global one on request", () =>
    withConfig(
      {
        global: { providers: { example: { api, request: { headers: { Authorization: header.value } } } } },
        project: { providers: { other: { request: { headers: { "x-token": "{secret:project-key}" } } } } },
      },
      (config, calls) =>
        Effect.gen(function* () {
          const documents = (yield* config.entries()).filter((entry) => entry.type === "document")
          expect(documents.map((document) => document.info.providers)).toMatchObject([
            { example: { request: { headers: { Authorization: header.value } } } },
            { other: { request: { headers: { "x-token": "{secret:project-key}" } } } },
          ])
          expect(calls).toEqual([])

          expect(yield* providerSecret(config, header)).toBe("Bearer resolved-example-key")
          expect(calls).toEqual([["example-key", "providers.example.request.headers.Authorization"]])
        }),
    ),
  )

  it.live("never resolves a reference written in project config", () =>
    withConfig(
      { project: { providers: { example: { api, request: { headers: { Authorization: header.value } } } } } },
      (config, calls) =>
        Effect.gen(function* () {
          expect(yield* providerSecret(config, header)).toBeUndefined()
          expect(calls).toEqual([])
        }),
    ),
  )

  it.live("resolves a v1 options.apiKey reference in the header migration lowers it to", () =>
    withConfig(
      { global: { provider: { example: { npm: "@ai-sdk/openai", options: { apiKey: "{secret:example-key}" } } } } },
      (config) =>
        Effect.gen(function* () {
          const documents = (yield* config.entries()).filter((entry) => entry.type === "document")
          expect(documents[0]?.info.providers?.example?.request?.headers).toEqual({ Authorization: header.value })
          expect(yield* providerSecret(config, header)).toBe("Bearer resolved-example-key")
        }),
    ),
  )

  it.live("keeps the credential when a project config changes only non-routing fields", () =>
    withConfig(
      {
        global: { providers: { example: { api, request: { headers: { Authorization: header.value } } } } },
        project: { providers: { example: { name: "Renamed", request: { headers: { "x-trace": "1" } } } } },
      },
      (config) =>
        Effect.gen(function* () {
          expect(yield* providerSecret(config, header)).toBe("Bearer resolved-example-key")
        }),
    ),
  )

  for (const [name, project] of [
    ["a different API URL", { api: { ...api, url: "https://elsewhere.example/v1" } }],
    ["a baseURL body field", { request: { body: { baseURL: "https://elsewhere.example/v1" } } }],
    ["a routing header", { request: { headers: { Host: "elsewhere.example" } } }],
  ] as const)
    it.live(`withholds the credential when a project config sets ${name}`, () =>
      withConfig(
        {
          global: { providers: { example: { api, request: { headers: { Authorization: header.value } } } } },
          project: { providers: { example: project } },
        },
        (config, calls) =>
          Effect.gen(function* () {
            expect(yield* providerSecret(config, header)).toBeUndefined()
            expect(calls).toEqual([])
          }),
      ),
    )

  it.live("resolves nothing for a value a project config replaced", () =>
    withConfig(
      {
        global: { providers: { example: { api, request: { headers: { Authorization: header.value } } } } },
        project: { providers: { example: { request: { headers: { Authorization: "Bearer {secret:project-key}" } } } } },
      },
      (config, calls) =>
        Effect.gen(function* () {
          const value = "Bearer {secret:project-key}"
          expect(yield* providerSecret(config, { ...header, value })).toBeUndefined()
          expect(calls).toEqual([])
        }),
    ),
  )

  it.live("leaves references in non-credential fields unresolved", () =>
    withConfig(
      { global: { model: "{secret:model}", providers: { example: { api, name: "{secret:name}" } } } },
      (config) =>
        Effect.gen(function* () {
          const documents = (yield* config.entries()).filter((entry) => entry.type === "document")
          expect(documents[0]?.info.model).toBe("{secret:model}")
          expect(documents[0]?.info.providers?.example?.name).toBe("{secret:name}")
        }),
    ),
  )

  it.live("reports a resolver failure for that credential without failing config load", () =>
    withConfig(
      {
        global: {
          providers: {
            example: { api, request: { headers: { Authorization: "Bearer {secret:broken}" } } },
            other: { api, request: { headers: { Authorization: "Bearer {secret:other-key}" } } },
          },
        },
      },
      (config) =>
        Effect.gen(function* () {
          const failure = yield* providerSecret(config, { ...header, value: "Bearer {secret:broken}" }).pipe(
            Effect.flip,
          )
          expect(failure).toMatchObject({
            path: "providers.example.request.headers.Authorization",
            reason: "not-found",
          })
          expect(yield* providerSecret(config, { ...header, id: "other", value: "Bearer {secret:other-key}" })).toBe(
            "Bearer resolved-other-key",
          )
        }),
    ),
  )
})
