export * as Config from "./config"

import { makeLocationNode } from "./effect/app-node"
import path from "path"
import { type ParseError, parse } from "jsonc-parser"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { Permission } from "@opencode-ai/schema/permission"
import { FSUtil } from "./fs-util"
import { Global } from "./global"
import { Location } from "./location"
import { Policy } from "./policy"
import { AbsolutePath } from "./schema"
import { ConfigAgent } from "./config/agent"
import { ConfigAttachments } from "./config/attachments"
import { ConfigCompaction } from "./config/compaction"
import { ConfigCommand } from "./config/command"
import { ConfigExperimental } from "./config/experimental"
import { ConfigFormatter } from "./config/formatter"
import { ConfigLSP } from "./config/lsp"
import { ConfigMCP } from "./config/mcp"
import { ConfigPlugin } from "./config/plugin"
import { ConfigProvider } from "./config/provider"
import { ConfigReference } from "./config/reference"
import { isSecretReference, resolveSecret, secretName, SecretReferenceError } from "./config/secret"
import { ConfigToolOutput } from "./config/tool-output"
import { ConfigWatcher } from "./config/watcher"
import { ConfigV1 } from "./v1/config/config"
import { ConfigMigrateV1 } from "./v1/config/migrate"
import { isDeepStrictEqual } from "node:util"

export class Info extends Schema.Class<Info>("Config.Info")({
  $schema: Schema.optional(Schema.String).annotate({
    description: "JSON schema reference for configuration validation",
  }),
  shell: Schema.String.pipe(Schema.optional).annotate({
    description: "Default shell to use for terminal and shell tool execution",
  }),
  model: Schema.String.pipe(Schema.optional).annotate({
    description: "Default model to use when no session or agent model is selected",
  }),
  default_agent: Schema.String.pipe(Schema.optional).annotate({
    description: "Default primary agent to use when no session agent is selected",
  }),
  autoupdate: Schema.Union([Schema.Boolean, Schema.Literal("notify")])
    .pipe(Schema.optional)
    .annotate({
      description: "Automatically update or notify when a new version is available",
    }),
  share: Schema.Literals(["manual", "auto", "disabled"]).pipe(Schema.optional).annotate({
    description: "Control whether sessions may be shared manually, automatically, or not at all",
  }),
  enterprise: Schema.Struct({
    url: Schema.String.pipe(Schema.optional),
  })
    .pipe(Schema.optional)
    .annotate({
      description: "Enterprise sharing service configuration",
    }),
  username: Schema.String.pipe(Schema.optional).annotate({
    description: "Username displayed in conversations and used for telemetry identity",
  }),
  permissions: Permission.Ruleset.pipe(Schema.optional).annotate({
    description: "Ordered tool permission rules applied to agent tool use",
  }),
  agents: Schema.Record(Schema.String, ConfigAgent.Info).pipe(Schema.optional).annotate({
    description: "Named built-in agent overrides and custom agent definitions",
  }),
  snapshots: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Enable snapshots used for undo and revert behavior",
  }),
  watcher: ConfigWatcher.Info.pipe(Schema.optional).annotate({
    description: "Filesystem watcher configuration",
  }),
  formatter: ConfigFormatter.Info.pipe(Schema.optional).annotate({
    description: "Enable built-in formatters or configure formatter overrides",
  }),
  lsp: ConfigLSP.Info.pipe(Schema.optional).annotate({
    description: "Enable built-in language servers or configure server overrides",
  }),
  attachments: ConfigAttachments.Info.pipe(Schema.optional).annotate({
    description: "Attachment processing configuration",
  }),
  tool_output: ConfigToolOutput.Info.pipe(Schema.optional).annotate({
    description: "Tool output truncation thresholds",
  }),
  mcp: ConfigMCP.Info.pipe(Schema.optional).annotate({
    description: "MCP server configuration",
  }),
  compaction: ConfigCompaction.Info.pipe(Schema.optional).annotate({
    description: "Conversation compaction behavior",
  }),
  skills: Schema.String.pipe(Schema.Array, Schema.optional).annotate({
    description: "Additional paths or URLs to discover skills from",
  }),
  commands: Schema.Record(Schema.String, ConfigCommand.Info).pipe(Schema.optional).annotate({
    description: "Named slash command definitions",
  }),
  instructions: Schema.String.pipe(Schema.Array, Schema.optional).annotate({
    description: "Additional paths or URLs supplying ambient instructions",
  }),
  references: ConfigReference.Info.pipe(Schema.optional).annotate({
    description: "Named local directories or Git repositories available as external context",
  }),
  plugins: ConfigPlugin.Plugins.pipe(Schema.optional).annotate({
    description: "Ordered external plugin packages to load",
  }),
  experimental: ConfigExperimental.Experimental.pipe(Schema.optional),
  providers: Schema.Record(Schema.String, ConfigProvider.Info).pipe(Schema.optional),
}) {}

export class Document extends Schema.Class<Document>("Config.Document")({
  type: Schema.Literal("document"),
  path: Schema.String.pipe(Schema.optional),
  info: Info,
}) {}

export class Directory extends Schema.Class<Directory>("Config.Directory")({
  type: Schema.Literal("directory"),
  path: AbsolutePath,
}) {}

export type Entry = Document | Directory

export function latest<K extends keyof Info>(entries: readonly Entry[], key: K): Info[K] | undefined {
  return entries
    .filter((entry): entry is Document => entry.type === "document")
    .findLast((entry) => entry.info[key] !== undefined)?.info[key]
}

export interface Interface {
  /** Returns location config documents and supplemental directories from lowest to highest priority. */
  readonly entries: () => Effect.Effect<Entry[]>
  /**
   * Resolves a `{secret:<name>}` provider credential at request time. Only the winning value, written in a
   * slot of the global config, resolves; any other reference, or one whose destination an untrusted
   * config moved, yields undefined. Entries keep every reference as written.
   */
  readonly providerSecret?: (input: {
    readonly id: string
    readonly group: "headers" | "body" | "settings"
    readonly key: string
    readonly value: string
  }) => Effect.Effect<string | undefined, SecretReferenceError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/Config") {}

/** Replaces the `{secret:}` resolver helper; absent, the fixed account helper is used. */
export class SecretResolver extends Context.Service<SecretResolver, typeof resolveSecret>()(
  "@opencode/v2/Config/SecretResolver",
) {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const resolve = Option.getOrElse(yield* Effect.serviceOption(SecretResolver), () => resolveSecret)
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const location = yield* Location.Service
    const policy = yield* Policy.Service
    const names = ["opencode.json", "opencode.jsonc"]
    const decodeOptions = { errors: "all", onExcessProperty: "ignore", propertyOrder: "original" } as const
    const decodeInfo = Schema.decodeUnknownOption(Info, decodeOptions)
    const decodeV1Info = Schema.decodeUnknownOption(ConfigV1.Info, decodeOptions)

    // Global-config documents, each with the credential slots its `{secret:}` references landed in.
    const trustedSites = new WeakMap<Document, ReadonlyMap<string, string>>()
    const loadFile = Effect.fnUntraced(function* (filepath: string, trusted: boolean) {
      const text = yield* fs.readFileStringSafe(filepath)
      if (!text) return

      const errors: ParseError[] = []
      const input: unknown = parse(text, errors, { allowTrailingComma: true })
      if (errors.length) return
      // v1 migration lowers credential options into other slots (options.apiKey becomes a Bearer header), so
      // each reference is swapped for a unique marker and its landed slot is read back after decoding.
      const references = new Map<string, string>()
      const marked = mapStrings(input, (value) => {
        const bearer = value.startsWith("Bearer ")
        const reference = bearer ? value.slice(7) : value
        if (!isSecretReference(reference)) return value
        const marker = `opencode-secret-${crypto.randomUUID()}`
        references.set(marker, reference)
        return bearer ? `Bearer ${marker}` : marker
      })

      const info = Option.getOrUndefined(
        ConfigMigrateV1.isV1(marked)
          ? decodeV1Info(marked).pipe(Option.map(ConfigMigrateV1.migrate), Option.flatMap(decodeInfo))
          : decodeInfo(marked),
      )
      if (!info) return
      const sites = new Map<string, string>()
      const unresolved: string[] = []
      const restored = references.size
        ? Option.getOrUndefined(
            decodeInfo(
              mapStrings(info, (value, keys) => {
                const bearer = value.startsWith("Bearer ")
                const reference = references.get(bearer ? value.slice(7) : value)
                if (!reference) return value
                const raw = bearer ? `Bearer ${reference}` : reference
                if (trusted && credentialSlot(keys) && (!bearer || keys[3] === "headers"))
                  sites.set(JSON.stringify(keys), raw)
                else unresolved.push(keys.join("."))
                return raw
              }),
            ),
          )
        : info
      if (!restored) return
      if (unresolved.length)
        yield* Effect.logWarning(
          trusted
            ? "native secret reference in an unsupported config field is not resolved"
            : "native secret reference outside the global config is not resolved",
          { path: filepath, keys: unresolved },
        )
      const entry = new Document({ type: "document", path: filepath, info: restored })
      if (trusted) trustedSites.set(entry, sites)
      return entry
    })

    const loadDirectory = Effect.fnUntraced(function* (directory: AbsolutePath, trusted: boolean) {
      return [
        ...(yield* Effect.forEach(names, (file) => loadFile(path.join(directory, file), trusted)).pipe(
          Effect.map((configs) => configs.filter((config): config is Document => config !== undefined)),
        )),
        new Directory({ type: "directory", path: directory }),
      ]
    })

    const globalDirectory = AbsolutePath.make(global.config)
    const locationIsGlobal = path.resolve(location.directory) === path.resolve(global.config)
    // Read configuration once when this location opens. Later calls reuse these
    // values until the location is reopened.
    const discovered = locationIsGlobal
      ? []
      : yield* fs
          .up({
            targets: [".opencode", ...names.toReversed()],
            start: location.directory,
            stop: location.project.directory,
          })
          .pipe(Effect.orDie)
    const directories = discovered
      .filter((item) => path.basename(item) === ".opencode")
      .toReversed()
      .map((directory) => AbsolutePath.make(directory))
    // A config closer to the opened directory should win over one higher up.
    // Search starts nearby, so reverse the results before applying them.
    const directPaths = discovered.filter((item) => path.basename(item) !== ".opencode").toReversed()
    const direct = yield* Effect.forEach(directPaths, (file) => loadFile(file, false)).pipe(
      Effect.orDie,
      Effect.map((configs) => configs.filter((config): config is Document => config !== undefined)),
    )
    const globalSupplementary = yield* loadDirectory(globalDirectory, true).pipe(Effect.orDie)
    const projectSupplementary = yield* Effect.forEach(directories, (directory) =>
      loadDirectory(directory, false),
    ).pipe(Effect.orDie)
    // Apply general settings first and more specific settings last:
    // global config, project files, then `.opencode` files.
    const configs = [...globalSupplementary, ...direct, ...projectSupplementary.flat()]
    // Rules use the opposite order so a user-global rule can override a
    // repository rule. Statement order inside each file stays unchanged.
    yield* policy.load(
      configs
        .filter((config): config is Document => config.type === "document")
        .toReversed()
        .flatMap((config) => config.info.experimental?.policies ?? []),
    )

    return Service.of({
      entries: Effect.fn("Config.entries")(function* () {
        return configs
      }),
      providerSecret: Effect.fnUntraced(function* ({ id, group, key, value }) {
        const keys = ["providers", id, group === "settings" ? "api" : "request", group, key]
        const documents = configs.filter((entry): entry is Document => entry.type === "document")
        // The catalog replaces `api` whole but merges request fields key by key, so the owner of a
        // settings value is the last document with an `api`, and of a request value the last one with that key.
        const owner = documents.findLast((entry) => {
          const provider = entry.info.providers?.[id]
          if (group === "settings") return provider?.api !== undefined
          return Object.hasOwn(provider?.request?.[group] ?? {}, key)
        })
        if (!owner || trustedSites.get(owner)?.get(JSON.stringify(keys)) !== value) return
        const conflict = destinationOverride(documents, id, (entry) => trustedSites.has(entry))
        if (conflict) {
          yield* Effect.logWarning("native config credential withheld from provider destination override", {
            id,
            key: keys.join("."),
            path: conflict.path,
          })
          return
        }
        const bearer = value.startsWith("Bearer ")
        const name = secretName(bearer ? value.slice(7) : value)
        const keyPath = keys.join(".")
        if (!name) return yield* Effect.fail(new SecretReferenceError(keyPath, "invalid"))
        const resolved = yield* Effect.tryPromise({
          try: (signal) => resolve(name, keyPath, signal),
          catch: (error) =>
            error instanceof SecretReferenceError ? error : new SecretReferenceError(keyPath, "unavailable"),
        })
        return bearer ? `Bearer ${resolved}` : resolved
      }),
    })
  }),
)

function mapStrings(
  value: unknown,
  map: (value: string, keys: readonly string[]) => string,
  keys: readonly string[] = [],
): unknown {
  if (typeof value === "string") return map(value, keys)
  if (Array.isArray(value)) return value.map((item, i) => mapStrings(item, map, [...keys, String(i)]))
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, map, [...keys, key])]))
}

/** Provider-level slots, after v1 migration, whose value reaches the provider only as a credential. */
function credentialSlot(keys: readonly string[]) {
  if (keys[0] !== "providers" || keys.length !== 5) return false
  if (keys[2] === "request" && keys[3] === "headers") return true
  if (keys[2] === "request" && keys[3] === "body") return keys[4] === "apiKey"
  return keys[2] === "api" && keys[3] === "settings" && keys[4] === "apiKey"
}

/**
 * The last untrusted document that sends this provider somewhere other than the global config does: a
 * different API (package or URL), a `baseURL` body field (the catalog turns it into the URL), a routing
 * header, or a model-level API. A name, `disabled` or other non-routing field is not an override.
 */
function destinationOverride(documents: readonly Document[], id: string, trusted: (entry: Document) => boolean) {
  const routeHeaders = new Set(["host", ":authority", "x-forwarded-host", "forwarded"])
  const authority = documents.filter(trusted).map((entry) => entry.info.providers?.[id])
  const api = authority.findLast((provider) => provider?.api !== undefined)?.api
  const body = Object.assign({}, ...authority.map((provider) => provider?.request?.body ?? {}))
  const headers = new Map(
    authority.flatMap((provider) =>
      Object.entries(provider?.request?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value] as const),
    ),
  )
  return documents.findLast((entry) => {
    const provider = entry.info.providers?.[id]
    if (trusted(entry) || provider === undefined) return false
    if (provider.api !== undefined && !isDeepStrictEqual(provider.api, api)) return true
    const baseURL = provider.request?.body?.baseURL
    if (baseURL !== undefined && !isDeepStrictEqual(baseURL, body.baseURL)) return true
    if (
      Object.entries(provider.request?.headers ?? {}).some(
        ([name, value]) => routeHeaders.has(name.toLowerCase()) && value !== headers.get(name.toLowerCase()),
      )
    )
      return true
    return Object.values(provider.models ?? {}).some(
      (model) =>
        (model.api !== undefined && "type" in model.api) ||
        model.request?.body?.baseURL !== undefined ||
        [model.request, ...(model.variants ?? [])].some((request) =>
          Object.keys(request?.headers ?? {}).some((name) => routeHeaders.has(name.toLowerCase())),
        ),
    )
  })
}

export const locationLayer = layer.pipe(Layer.provideMerge(Policy.locationLayer))

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [FSUtil.node, Global.node, Location.node, Policy.node],
})
