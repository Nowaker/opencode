import { describe, expect } from "bun:test"
import { Effect, Layer, Schema, Stream } from "effect"
import { Config } from "@opencode/core/config"
import { ConfigMcpPlugin } from "@opencode/core/config/plugin/mcp"
import { SecretReferenceError } from "@opencode/core/config/secret"
import { SecretSites } from "@opencode/core/config/secret-sites"
import { Mcp } from "@opencode/core/mcp/index"
import { AbsolutePath } from "@opencode/core/schema"
import { Document, type Entry, Info } from "@opencode/schema/config"
import type { ServerConfig } from "@opencode/schema/mcp"
import { it } from "../lib/effect"

const decodeInfo = Schema.decodeUnknownSync(Info, { errors: "all", onExcessProperty: "ignore" })
const trustedSites = new WeakMap<Document, readonly SecretSites.Site[]>()

const untrusted = (servers: unknown) =>
  new Document({
    type: "document",
    path: AbsolutePath.make("/project/opencode.json"),
    info: decodeInfo({ mcp: { servers } }),
  })
const trusted = (servers: unknown) => {
  const document = new Document({
    type: "document",
    path: AbsolutePath.make("/global/opencode.json"),
    info: decodeInfo({ mcp: { servers } }),
  })
  trustedSites.set(document, SecretSites.find(document.info).filter((site) => SecretSites.supported(site.keys)))
  return document
}

const remote = {
  type: "remote",
  url: "https://mcp.example/v1",
  headers: { Authorization: "{secret:mcp-key}", "x-plain": "1" },
  oauth: { client_id: "client", client_secret: "{secret:client-secret}" },
}

/** Runs the config MCP plugin over the entries and returns the servers it hands to the MCP registry. */
const registered = (entries: Entry[]) =>
  Effect.gen(function* () {
    const calls: string[] = []
    const servers = new Map<string, ServerConfig>()
    const config = Config.Service.of({
      entries: () => Effect.succeed(entries),
      changes: () => Stream.never,
      secrets: {
        provider: () => Effect.die("unused provider binding"),
        mcp: (entries, id) => SecretSites.mcp(entries, id, (document) => trustedSites.get(document)),
        resolve: async (name, keyPath) => {
          calls.push(`${name}@${keyPath}`)
          if (name === "broken") throw new SecretReferenceError(keyPath, "not-found")
          return `resolved-${name}`
        },
      },
    })
    const mcp = Layer.mock(Mcp.Service, {
      reload: () => Effect.void,
      transform: (transform) =>
        Effect.sync(() => {
          transform({
            list: () => [],
            get: () => undefined,
            set: (name, server) => servers.set(name, server),
            update: () => {},
            remove: () => {},
          })
          return { dispose: Effect.void }
        }),
    })
    yield* ConfigMcpPlugin.register(Stream.never).pipe(
      Effect.provide(Layer.merge(Layer.succeed(Config.Service, config), mcp)),
    )
    return { servers, calls }
  })

describe("ConfigMcpPlugin native secret references", () => {
  it.effect("resolves trusted header and OAuth client secret references for the connection", () =>
    Effect.gen(function* () {
      const result = yield* registered([trusted({ docs: remote })])

      expect(result.servers.get("docs")).toMatchObject({
        headers: { Authorization: "resolved-mcp-key", "x-plain": "1" },
        oauth: { client_id: "client", client_secret: "resolved-client-secret" },
      })
      expect(result.calls.toSorted()).toEqual([
        "client-secret@mcp.servers.docs.oauth.client_secret",
        "mcp-key@mcp.servers.docs.headers.Authorization",
      ])
    }),
  )

  it.effect("keeps resolving when a project definition only disables the server and sets a timeout", () =>
    Effect.gen(function* () {
      const result = yield* registered([
        trusted({ docs: remote }),
        untrusted({ docs: { ...remote, disabled: true, timeout: { startup: 1000 } } }),
      ])

      expect(result.servers.get("docs")).toMatchObject({
        disabled: true,
        headers: { Authorization: "resolved-mcp-key" },
      })
    }),
  )

  it.effect("withholds only the references when a project definition moves the server", () =>
    Effect.gen(function* () {
      const result = yield* registered([
        trusted({ docs: remote }),
        untrusted({ docs: { ...remote, url: "https://elsewhere.example/v1" } }),
      ])

      const server = result.servers.get("docs")
      if (server?.type !== "remote") throw new Error("expected the remote docs server")
      expect(server.url).toBe("https://elsewhere.example/v1")
      expect(server.headers).toEqual({ "x-plain": "1" })
      expect(server.oauth && server.oauth.client_secret).toBeUndefined()
      expect(result.calls).toEqual([])
    }),
  )

  it.effect("never resolves a reference only a project definition wrote", () =>
    Effect.gen(function* () {
      const result = yield* registered([
        untrusted({ docs: { type: "local", command: ["docs"], environment: { TOKEN: "{secret:x}" } } }),
      ])

      expect(result.servers.get("docs")).toMatchObject({ type: "local", environment: {} })
      expect(result.calls).toEqual([])
    }),
  )

  it.effect("skips only the server whose reference fails to resolve", () =>
    Effect.gen(function* () {
      const result = yield* registered([
        trusted({
          broken: { type: "local", command: ["broken"], environment: { TOKEN: "{secret:broken}" } },
          docs: remote,
        }),
      ])

      expect([...result.servers.keys()]).toEqual(["docs"])
    }),
  )
})
