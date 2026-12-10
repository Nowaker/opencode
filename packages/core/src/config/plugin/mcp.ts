export * as ConfigMcpPlugin from "./mcp.js"

import { define } from "@opencode/plugin/effect/plugin"
import type { Document } from "@opencode/schema/config"
import type { ServerConfig } from "@opencode/schema/mcp"
import { Effect, Stream } from "effect"
import { Config } from "../../config.js"
import { Mcp } from "../../mcp/index.js"
import { ConfigSecret } from "../secret.js"
import { SecretSites } from "../secret-sites.js"

export const Plugin = define({
  id: "opencode.config.mcp",
  effect: Effect.fn(function* (ctx) {
    yield* register(ctx.event.subscribe({ types: ["config.updated"] }))
  }),
})

export const register = Effect.fn("ConfigMCPPlugin.register")(function* (
  events: Stream.Stream<{ readonly type: string }, unknown>,
) {
  const config = yield* Config.Service
  const mcp = yield* Mcp.Service
  const loaded = { servers: new Map<string, ServerConfig>() }

  const load = Effect.fnUntraced(function* () {
    const entries = yield* config.entries()
    const documents = entries.filter((entry): entry is Document => entry.type === "document")
    // Global timeout defaults merge in config order; each server can override them.
    const timeout = Object.assign(
      {},
      ...documents.flatMap((entry) => (entry.info.mcp?.timeout ? [entry.info.mcp.timeout] : [])),
    )
    const definitions = new Map<string, ServerConfig>()
    for (const document of documents) {
      for (const [name, server] of Object.entries(document.info.mcp?.servers ?? {})) definitions.set(name, server)
    }
    const servers = yield* Effect.forEach(definitions, ([name, server]) =>
      withSecrets(name, server, config.secrets?.mcp(entries, name)).pipe(
        Effect.map((resolved) => [[name, { ...resolved, timeout: { ...timeout, ...server.timeout } }] as const]),
        // A failed resolver leaves this one server out; every other server still loads.
        Effect.catch((error) =>
          Effect.logWarning("MCP server skipped: native secret reference unavailable", {
            id: name,
            key: error.path,
            reason: error.reason,
          }).pipe(Effect.as([])),
        ),
      ),
    )
    loaded.servers = new Map(servers.flat())
  })

  /**
   * Resolves the server's `{secret:}` references its binding allows. Any other reference, and every reference while
   * a lower-trust config moved the server's destination, is left out of the connection rather than sent as written.
   */
  const withSecrets = Effect.fnUntraced(function* (
    id: string,
    server: ServerConfig,
    binding: SecretSites.Binding | undefined,
  ) {
    const resolve = Effect.fnUntraced(function* (field: string, key: string, value: string) {
      if (!ConfigSecret.isSecretReference(value)) return value
      const site = binding?.sites.find((site) => site.keys[3] === field && site.keys[4] === key && site.value === value)
      if (!site || !config.secrets) return undefined
      if (binding?.conflict) {
        yield* Effect.logWarning("native config credential withheld from MCP destination override", {
          id,
          key: site.keys.join("."),
          path: binding.conflict.path,
        })
        return undefined
      }
      return yield* ConfigSecret.resolveValue(config.secrets.resolve, value, site.keys.join("."))
    })
    const record = Effect.fnUntraced(function* (field: string, values: Readonly<Record<string, string>> | undefined) {
      if (values === undefined) return undefined
      const pairs = yield* Effect.forEach(Object.entries(values), ([key, value]) =>
        resolve(field, key, value).pipe(Effect.map((next) => (next === undefined ? [] : [[key, next] as const]))),
      )
      return Object.fromEntries(pairs.flat())
    })
    if (server.type === "local") return { ...server, environment: yield* record("environment", server.environment) }
    const secret = server.oauth ? server.oauth.client_secret : undefined
    return {
      ...server,
      headers: yield* record("headers", server.headers),
      oauth:
        server.oauth && secret !== undefined
          ? { ...server.oauth, client_secret: yield* resolve("oauth", "client_secret", secret) }
          : server.oauth,
    }
  })

  const refresh = load().pipe(Effect.andThen(mcp.reload()))
  if (config.configuration) yield* config.configuration.observe(refresh)
  yield* events.pipe(
    Stream.filter((event) => !config.configuration?.published(event)),
    Stream.filter((event) => event.type === "config.updated"),
    Stream.runForEach(() =>
      refresh.pipe(
        Effect.catchCause((cause) => Effect.logError("failed to reload MCP config", { cause })),
      ),
    ),
    Effect.ignore,
    Effect.forkScoped({ startImmediately: true }),
  )

  // Subscribe before the initial load so updates racing it trigger a rebuild.
  yield* load()
  yield* mcp.transform((editor) => {
    for (const [name, server] of loaded.servers) {
      if (editor.get(name)) continue
      editor.set(name, server)
    }
  })
})
