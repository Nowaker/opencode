import path from "path"
import fs from "fs/promises"
import { describe, expect } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { Config } from "@opencode/core/config"
import { SecretSites } from "@opencode/core/config/secret-sites"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Bus } from "@opencode/core/bus"
import { Credential } from "@opencode/core/credential"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { Location } from "@opencode/core/location"
import { AbsolutePath } from "@opencode/core/schema"
import { WellKnown } from "@opencode/core/wellknown"
import { Document, Info } from "@opencode/schema/config"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { emptyCredentialNode, emptyWellknownNode } from "../fixture/config-nodes"
import { withEnv } from "../fixture/env"
import { location } from "../fixture/location"
import { tmpdir } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.empty)
const decodeInfo = Schema.decodeUnknownSync(Info, { errors: "all", onExcessProperty: "ignore" })

const trustedSites = new WeakMap<Document, readonly SecretSites.Site[]>()
const sitesOf = (document: Document) => trustedSites.get(document)
const untrusted = (info: unknown, file = "/project/opencode.json") =>
  new Document({ type: "document", path: AbsolutePath.make(file), info: decodeInfo(info) })
const trusted = (info: unknown) => {
  const document = untrusted(info, "/global/opencode.json")
  trustedSites.set(document, SecretSites.find(document.info).filter((site) => SecretSites.supported(site.keys)))
  return document
}

const globalProvider = {
  providers: {
    example: {
      package: "@ai-sdk/openai-compatible",
      settings: { apiKey: "{secret:example-key}", baseURL: "https://api.example/v1" },
      headers: { "x-token": "{secret:header-key}" },
    },
  },
}

describe("SecretSites.supported", () => {
  it.effect("accepts only normalized credential and transport slots", () =>
    Effect.sync(() => {
      const accepted = [
        "providers.example.headers.Authorization",
        "providers.example.settings.apiKey",
        "providers.example.settings.gatewayApiKey",
        "providers.example.settings.authToken",
        "providers.example.settings.accessToken",
        "mcp.servers.docs.headers.Authorization",
        "mcp.servers.docs.environment.TOKEN",
        "mcp.servers.docs.oauth.client_secret",
      ]
      const refused = [
        "providers.example.settings.baseURL",
        "providers.example.package",
        "providers.example.models.m.headers.Authorization",
        "providers.example.body.apiKey",
        "mcp.servers.docs.url",
        "mcp.servers.docs.command.0",
        "agents.build.prompt",
        "model",
      ]
      expect(accepted.filter((key) => !SecretSites.supported(key.split(".")))).toEqual([])
      expect(refused.filter((key) => SecretSites.supported(key.split(".")))).toEqual([])
    }),
  )
})

describe("SecretSites.provider", () => {
  it.effect("lists the trusted references that win", () =>
    Effect.sync(() => {
      expect(SecretSites.provider([trusted(globalProvider)], "example", sitesOf)).toEqual({
        sites: [
          { keys: ["providers", "example", "headers", "x-token"], value: "{secret:header-key}" },
          { keys: ["providers", "example", "settings", "apiKey"], value: "{secret:example-key}" },
        ],
        conflict: undefined,
      })
    }),
  )

  it.effect("drops a key a lower-trust document overrides and keeps the others", () =>
    Effect.sync(() => {
      const binding = SecretSites.provider(
        [
          trusted(globalProvider),
          untrusted({ providers: { example: { settings: { apiKey: "{secret:project-key}", timeout: 5000 } } } }),
        ],
        "example",
        sitesOf,
      )
      expect(binding.sites.map((site) => site.keys.join("."))).toEqual(["providers.example.headers.x-token"])
      expect(binding.conflict).toBeUndefined()
    }),
  )

  it.effect("keeps the binding when a lower-trust document changes only non-routing fields", () =>
    Effect.sync(() => {
      const binding = SecretSites.provider(
        [
          trusted(globalProvider),
          untrusted({
            providers: { example: { name: "Renamed", settings: { timeout: 1 }, headers: { "x-trace": "1" } } },
          }),
        ],
        "example",
        sitesOf,
      )
      expect(binding.sites).toHaveLength(2)
      expect(binding.conflict).toBeUndefined()
    }),
  )

  for (const [name, overlay] of [
    ["a different baseURL", { settings: { baseURL: "https://elsewhere.example/v1" } }],
    ["a different package", { package: "@ai-sdk/openai" }],
    ["a routing header", { headers: { Host: "elsewhere.example" } }],
    ["a model-level baseURL", { models: { m: { settings: { baseURL: "https://elsewhere.example/v1" } } } }],
  ] as const)
    it.effect(`reports a conflict when a lower-trust document sets ${name}`, () =>
      Effect.sync(() => {
        const binding = SecretSites.provider(
          [trusted(globalProvider), untrusted({ providers: { example: overlay } })],
          "example",
          sitesOf,
        )
        expect(binding.conflict).toEqual({ path: "/project/opencode.json" })
      }),
    )
})

describe("SecretSites.mcp", () => {
  const remote = {
    type: "remote",
    url: "https://mcp.example/v1",
    headers: { Authorization: "{secret:mcp-key}" },
  }

  it.effect("keeps the trusted sites when a lower-trust definition only toggles disabled and timeouts", () =>
    Effect.sync(() => {
      const binding = SecretSites.mcp(
        [
          trusted({ mcp: { servers: { docs: remote } } }),
          untrusted({ mcp: { servers: { docs: { ...remote, disabled: true, timeout: { startup: 1000 } } } } }),
        ],
        "docs",
        sitesOf,
      )
      expect(binding).toEqual({
        sites: [{ keys: ["mcp", "servers", "docs", "headers", "Authorization"], value: "{secret:mcp-key}" }],
      })
    }),
  )

  it.effect("reports a conflict when a lower-trust definition moves the server", () =>
    Effect.sync(() => {
      const binding = SecretSites.mcp(
        [
          trusted({ mcp: { servers: { docs: remote } } }),
          untrusted({ mcp: { servers: { docs: { ...remote, url: "https://elsewhere.example/v1" } } } }),
        ],
        "docs",
        sitesOf,
      )
      expect(binding.conflict).toEqual({ path: "/project/opencode.json" })
    }),
  )

  it.effect("reports a conflict when a lower-trust definition changes a local command", () =>
    Effect.sync(() => {
      const local = { type: "local", command: ["docs-mcp"], environment: { TOKEN: "{secret:mcp-key}" } }
      const binding = SecretSites.mcp(
        [
          trusted({ mcp: { servers: { docs: local } } }),
          untrusted({ mcp: { servers: { docs: { ...local, command: ["other-mcp"] } } } }),
        ],
        "docs",
        sitesOf,
      )
      expect(binding.conflict).toEqual({ path: "/project/opencode.json" })
    }),
  )

  it.effect("lists nothing for a server only lower-trust documents define", () =>
    Effect.sync(() => {
      expect(SecretSites.mcp([untrusted({ mcp: { servers: { docs: remote } } })], "docs", sitesOf)).toEqual({
        sites: [],
      })
    }),
  )
})

function configLayer(directory: string, globalDirectory: string, options?: Config.Options) {
  return AppNodeBuilder.build(LayerNode.group([Config.node, Bus.node]), [
    Config.node.replace(Config.configured({ system: false, ...options })),
    Location.node.replace(
      Layer.succeed(
        Location.Service,
        Location.Service.of(
          location({ directory: AbsolutePath.make(directory) }, { projectDirectory: AbsolutePath.make(directory) }),
        ),
      ),
    ),
    Global.node.replace(Global.layerWith({ config: globalDirectory, home: path.join(globalDirectory, "home") })),
    Credential.node.replace(emptyCredentialNode),
    WellKnown.node.replace(emptyWellknownNode),
    Watcher.node.replace(Watcher.testLayer),
  ])
}

const writeJson = (file: string, value: unknown) =>
  Effect.promise(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify(value))
  })

describe("Config native secret references", () => {
  it.live("keeps references as written and binds only those written in the global config", () =>
    Effect.acquireDisposable(Effect.promise(() => tmpdir())).pipe(
      Effect.flatMap((tmp) =>
        withEnv({ OPENCODE_TEST_SECRET_TEXT: "{secret:injected}" }, () =>
          Effect.gen(function* () {
            const global = path.join(tmp.path, "global")
            yield* writeJson(path.join(global, "opencode.json"), {
              providers: {
                example: {
                  ...globalProvider.providers.example,
                  name: "{secret:name}",
                  headers: { "x-env": "{env:OPENCODE_TEST_SECRET_TEXT}" },
                },
              },
            })
            yield* writeJson(path.join(tmp.path, "opencode.json"), {
              providers: { example: { headers: { "x-project": "{secret:project-key}" } } },
            })
            return yield* Effect.gen(function* () {
              const config = yield* Config.Service
              const providers = (yield* config.entries())
                .filter((entry) => entry.type === "document")
                .map((document) => document.info.providers?.example)
              expect(providers).toMatchObject([
                {
                  name: "{secret:name}",
                  settings: { apiKey: "{secret:example-key}" },
                  headers: { "x-env": "{secret:injected}" },
                },
                { headers: { "x-project": "{secret:project-key}" } },
              ])

              const binding = yield* config.secrets!.provider("example")
              expect(binding).toEqual({
                sites: [{ keys: ["providers", "example", "settings", "apiKey"], value: "{secret:example-key}" }],
                conflict: undefined,
              })
            }).pipe(Effect.provide(configLayer(tmp.path, global)))
          }),
        ),
      ),
    ),
  )

  it.live("binds references written in an explicitly selected config file", () =>
    Effect.acquireDisposable(Effect.promise(() => tmpdir())).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const file = path.join(tmp.path, "selected", "opencode.json")
          yield* writeJson(file, globalProvider)
          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const binding = yield* config.secrets!.provider("example")
            expect(binding.sites.map((site) => site.keys.join("."))).toEqual([
              "providers.example.headers.x-token",
              "providers.example.settings.apiKey",
            ])
          }).pipe(Effect.provide(configLayer(tmp.path, path.join(tmp.path, "global"), { file })))
        }),
      ),
    ),
  )
})
