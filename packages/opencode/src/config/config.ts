import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { httpClient } from "@opencode-ai/core/effect/app-node-platform"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import path from "path"
import { pathToFileURL } from "url"
import os from "os"
import { mergeDeep } from "remeda"
import { Global } from "@opencode-ai/core/global"
import fsNode from "fs/promises"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Auth } from "../auth"
import { Env } from "../env"
import { applyEdits, modify } from "jsonc-parser"
import { InstallationBaseVersion, InstallationLocal } from "@opencode-ai/core/installation/version"
import { existsSync } from "fs"
import { Account } from "@/account/account"
import { isRecord } from "@/util/record"
import type { ConsoleState } from "@opencode-ai/core/v1/config/console-state"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import type { SecretReferenceError } from "@opencode-ai/core/config/secret"
import { Context, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import type { InstanceContext } from "../project/instance-context"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { RemoteAuthError } from "@opencode-ai/core/v1/config/error"
import { ConfigPermissionV1 } from "@opencode-ai/core/v1/config/permission"
import { ConfigPluginV1 } from "@opencode-ai/core/v1/config/plugin"
import { ConfigAgent } from "./agent"
import { ConfigCommand } from "./command"
import { ConfigManaged } from "./managed"
import { ConfigParse } from "./parse"
import { ConfigPaths } from "./paths"
import { ConfigPlugin } from "./plugin"
import { ConfigSecrets } from "./secret"
import { ConfigVariable } from "./variable"
import { ConfigV2Compat } from "./v2-compat"
import { Npm } from "@opencode-ai/core/npm"
import { withTransientReadRetry } from "@/util/effect-http-client"

// Custom merge function that concatenates array fields instead of replacing them
// Keep remeda's deep conditional merge type out of hot config-loading paths; TS profiling showed it dominates here.
function mergeConfig(target: Info, source: Info): Info {
  return mergeDeep(target, source) as Info
}

function mergeConfigConcatArrays(target: Info, source: Info): Info {
  const merged = mergeConfig(target, source)
  if (target.instructions && source.instructions) {
    merged.instructions = Array.from(new Set([...target.instructions, ...source.instructions]))
  }
  return merged
}

function normalizeLoadedConfig(data: unknown) {
  if (!isRecord(data)) return data
  const copy = { ...data }
  const hadLegacy = "theme" in copy || "keybinds" in copy || "tui" in copy
  if (!hadLegacy) return copy
  delete copy.theme
  delete copy.keybinds
  delete copy.tui
  return copy
}

async function substituteWellKnownRemoteConfig(input: {
  value: unknown
  dir: string
  source: string
  env: Record<string, string>
}) {
  if (!isRecord(input.value) || typeof input.value.url !== "string") return undefined

  ConfigSecrets.prepare(JSON.stringify(input.value), input.source, "untrusted")

  const url = await ConfigVariable.substitute({
    text: input.value.url,
    type: "virtual",
    dir: input.dir,
    source: input.source,
    env: input.env,
  })
  const headers = isRecord(input.value.headers)
    ? Object.fromEntries(
        await Promise.all(
          Object.entries(input.value.headers)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string")
            .map(async ([key, value]) => [
              key,
              await ConfigVariable.substitute({
                text: value,
                type: "virtual",
                dir: input.dir,
                source: input.source,
                env: input.env,
              }),
            ]),
        ),
      )
    : undefined

  return { url, headers }
}

async function resolveLoadedPlugins<T extends { plugin?: ConfigPluginV1.Spec[] }>(config: T, filepath: string) {
  if (!config.plugin) return config
  for (let i = 0; i < config.plugin.length; i++) {
    // Normalize path-like plugin specs while we still know which config file declared them.
    // This prevents `./plugin.ts` from being reinterpreted relative to some later merge location.
    config.plugin[i] = await ConfigPlugin.resolvePluginSpec(config.plugin[i], filepath)
  }
  return config
}

type Info = ConfigV1.Info & {
  // plugin_origins is derived state, not a persisted config field. It keeps each winning plugin spec together
  // with the file and scope it came from so later runtime code can make location-sensitive decisions.
  plugin_origins?: ConfigPlugin.Origin[]
}

type State = {
  inspect: Info
  runtime: Effect.Effect<Info>
  providerOverrides: ReadonlyMap<string, ConfigSecrets.Override>
  providerReferences: ReadonlyMap<string, readonly ConfigSecrets.ProviderReference[]>
  loggedProviderBlocks: Set<string>
  mcpSecretIDs: ReadonlySet<string>
  directories: string[]
  deps: Fiber.Fiber<void>[]
  consoleState: ConsoleState
}

export interface Interface {
  readonly get: () => Effect.Effect<Info>
  readonly getGlobal: () => Effect.Effect<Info>
  readonly inspect: () => Effect.Effect<Info>
  readonly inspectDirectory: (directory: string) => Effect.Effect<Info>
  readonly inspectGlobal: () => Effect.Effect<Info>
  readonly providerSecretBlock: (providerID: string) => Effect.Effect<boolean>
  readonly providerSecretReferences: (providerID: string) => Effect.Effect<readonly ConfigSecrets.ProviderReference[]>
  readonly mcpHasSecret: (id: string) => Effect.Effect<boolean>
  readonly getConsoleState: () => Effect.Effect<ConsoleState>
  readonly update: (config: Info) => Effect.Effect<void>
  readonly updateGlobal: (config: Info) => Effect.Effect<{ info: Info; changed: boolean }>
  readonly invalidate: () => Effect.Effect<void>
  readonly directories: () => Effect.Effect<string[]>
  readonly waitForDependencies: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Config") {}

export const use = serviceUse(Service)

function globalConfigFile() {
  const candidates = ["opencode.jsonc", "opencode.json", "config.json"].map((file) =>
    path.join(Global.Path.config, file),
  )
  for (const file of candidates) {
    if (existsSync(file)) return file
  }
  return candidates[0]
}

function patchJsonc(input: string, patch: unknown, path: string[] = []): string {
  if (!isRecord(patch)) {
    const edits = modify(input, path, patch, {
      formattingOptions: {
        insertSpaces: true,
        tabSize: 2,
      },
    })
    return applyEdits(input, edits)
  }

  return Object.entries(patch).reduce((result, [key, value]) => patchJsonc(result, value, [...path, key]), input)
}

function writable(info: Info) {
  const { plugin_origins: _plugin_origins, ...next } = info
  return next
}

function writableGlobal(info: Info) {
  const next = writable(info)
  // When a user changes config from a value back to default in the Desktop app, we don't want to leave a blank `"shell": "",` key
  if ("shell" in next && next.shell === "") return { ...next, shell: undefined }
  return next
}

type Loaded = { readonly config: Info; readonly references: ConfigSecrets.References }

function warnBlockedSecret(kind: "provider" | "mcp", id: string, override: ConfigSecrets.Override) {
  return Effect.logWarning("withholding config secret after an untrusted destination override", {
    kind,
    id,
    overlay: override.source,
    key: override.key,
  })
}

const materialize = Effect.fnUntraced(function* (runtime: Info, refs: ConfigSecrets.References) {
  const resolve = yield* ConfigVariable.SecretResolver
  const failures: { readonly error: SecretReferenceError; readonly ref: ConfigSecrets.Reference }[] = []
  const result = yield* Effect.promise((signal) => ConfigSecrets.materialize(runtime, refs, {
    resolve,
    signal,
    onFailure: (error, ref) => failures.push({ error, ref }),
  }))
  for (const { error } of failures) {
    yield* Effect.logWarning("could not resolve config secret", { path: error.path, reason: error.reason })
  }
  const disabled = failures.flatMap(({ ref }) =>
    ref.path[0] === "provider" && ref.path[2] === "options" && ref.path[3] === "baseURL" ? [String(ref.path[1])] : [],
  )
  return disabled.length ? { ...result, disabled_providers: [...new Set([...(result.disabled_providers ?? []), ...disabled])] } : result
})

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const authSvc = yield* Auth.Service
    const accountSvc = yield* Account.Service
    const env = yield* Env.Service
    const npmSvc = yield* Npm.Service
    const http = yield* HttpClient.HttpClient

    const readConfigFile = (filepath: string) => fs.readFileStringSafe(filepath).pipe(Effect.orDie)

    const decodeConfig = Effect.fnUntraced(function* (input: unknown, source: string) {
      const result = ConfigV2Compat.lower(normalizeLoadedConfig(input), source)
      yield* Effect.forEach(result.diagnostics, (diagnostic) =>
        Effect.logWarning("configuration compatibility diagnostic", {
          source,
          path: diagnostic.path,
          kind: diagnostic.kind,
          action: diagnostic.message,
        }),
      )
      return ConfigParse.schema(ConfigV1.Info, result.value, source)
    })

    const fetchRemoteJson = Effect.fnUntraced(function* <S extends Schema.Top>(
      url: string,
      headers: Record<string, string> | undefined,
      schema: S,
      loginOrigin: string,
    ) {
      const response = yield* HttpClient.filterStatusOk(withTransientReadRetry(http))
        .execute(
          HttpClientRequest.get(url).pipe(HttpClientRequest.acceptJson, HttpClientRequest.setHeaders(headers ?? {})),
        )
        .pipe(
          Effect.catch((error) => Effect.die(new Error(`failed to fetch remote config from ${url}: ${String(error)}`))),
        )
      const body = yield* response.text.pipe(
        Effect.catch((error) => Effect.die(new Error(`failed to read remote config from ${url}: ${String(error)}`))),
      )
      // An auth proxy can answer with an HTML login page at HTTP 200 (passes filterStatusOk); treat it as a re-auth error, not a decode failure.
      const contentType = (response.headers["content-type"] ?? "").toLowerCase()
      if (contentType.includes("html") || /^\s*<!doctype|^\s*<html/i.test(body)) {
        return yield* Effect.die(new RemoteAuthError({ url: loginOrigin, remote: url }))
      }
      return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(body).pipe(
        Effect.catch((error) => Effect.die(new Error(`failed to decode remote config from ${url}: ${String(error)}`))),
      )
    })

    const loadConfig = Effect.fnUntraced(function* (
      text: string,
      options: { path: string } | { dir: string; source: string },
      input?: { readonly trusted?: boolean; readonly env?: Record<string, string>; readonly readOnly?: boolean },
    ) {
      const source = "path" in options ? options.path : options.source
      const marked = ConfigSecrets.prepare(text, source, input?.trusted ? "operator" : "untrusted")
      const expanded = yield* Effect.promise(() =>
        ConfigVariable.substitute(
          "path" in options
            ? { text: marked.text, type: "path", path: options.path, env: input?.env }
            : { text: marked.text, type: "virtual", ...options, env: input?.env },
        ),
      )
      const parsed = ConfigParse.jsonc(expanded, source)
      const data = yield* decodeConfig(parsed, source)
      ConfigSecrets.checkPaths(data, marked.references)
      if (!("path" in options)) return { config: data, references: marked.references }

      yield* Effect.promise(() => resolveLoadedPlugins(data, options.path))
      if (!data.$schema) {
        data.$schema = "https://opencode.ai/config.json"
        if (!input?.readOnly) {
          const updated = text.replace(/^\s*\{/, '{\n  "$schema": "https://opencode.ai/config.json",')
          yield* fs.writeFileString(options.path, updated).pipe(Effect.catch(() => Effect.void))
        }
      }
      return { config: data, references: marked.references }
    })

    const loadFile = Effect.fnUntraced(function* (filepath: string, input?: Parameters<typeof loadConfig>[2]) {
      yield* Effect.logInfo("loading", { path: filepath })
      const text = yield* readConfigFile(filepath)
      if (!text) return { config: {}, references: new Map() } satisfies Loaded
      return yield* loadConfig(text, { path: filepath }, input)
    })

    const loadGlobal = Effect.fnUntraced(function* (env?: Record<string, string>, readOnly = false) {
      let result: Info = {}
      const references = new Map<string, ConfigSecrets.Reference>()
      // Seed the default global config with the schema for editor completion, but avoid writing when the user
      // explicitly routes config through env-provided paths or content.
      if (!readOnly && !Flag.OPENCODE_CONFIG && !Flag.OPENCODE_CONFIG_DIR && !Flag.OPENCODE_CONFIG_CONTENT) {
        const file = globalConfigFile()
        if (!existsSync(file)) {
          yield* fs
            .writeWithDirs(file, JSON.stringify({ $schema: "https://opencode.ai/config.json" }, null, 2))
            .pipe(Effect.catch(() => Effect.void))
        }
      }
      for (const file of ["config.json", "opencode.json", "opencode.jsonc"]) {
        const next = yield* loadFile(path.join(Global.Path.config, file), { env, trusted: true, readOnly })
        result = mergeConfig(result, next.config)
        for (const [key, reference] of next.references) references.set(key, reference)
      }

      const legacy = path.join(Global.Path.config, "config")
      if (existsSync(legacy)) {
        yield* Effect.promise(() =>
          import(pathToFileURL(legacy).href, { with: { type: "toml" } })
            .then(async (mod) => {
              const { provider, model, ...rest } = mod.default
              if (provider && model) result.model = `${provider}/${model}`
              result["$schema"] = "https://opencode.ai/config.json"
              result = mergeConfig(result, rest)
              if (!readOnly) {
                const raw = ConfigSecrets.inspect(result, references)
                await fsNode.writeFile(path.join(Global.Path.config, "config.json"), JSON.stringify(raw, null, 2))
                await fsNode.unlink(legacy)
              }
            })
            .catch(() => {}),
        )
      }

      return { config: result, references } satisfies Loaded
    })

    const [cachedGlobal, invalidateGlobal] = yield* Effect.cachedInvalidateWithTTL(
      loadGlobal().pipe(
        Effect.tapError((error) =>
          Effect.logError("failed to load global config, using defaults", { error: String(error) }),
        ),
        Effect.orElseSucceed((): Loaded => ({ config: {}, references: new Map() })),
      ),
      Duration.infinity,
    )

    const [runtimeGlobal, invalidateRuntimeGlobal] = yield* Effect.cachedInvalidateWithTTL(
      Effect.gen(function* () {
        const global = yield* cachedGlobal
        const plan = ConfigSecrets.plan(global.config, global.references)
        return yield* materialize(plan.runtime, plan.live)
      }),
      Duration.infinity,
    )

    const getGlobal = Effect.fn("Config.getGlobal")(function* () {
      return yield* runtimeGlobal
    })

    const inspectGlobal = Effect.fn("Config.inspectGlobal")(function* () {
      const global = yield* loadGlobal(undefined, true)
      return ConfigSecrets.inspect(global.config, global.references)
    })

    const ensureGitignore = Effect.fn("Config.ensureGitignore")(function* (dir: string) {
      yield* fs.ensureDir(dir)
      const gitignore = path.join(dir, ".gitignore")
      const hasIgnore = yield* fs.existsSafe(gitignore)
      if (!hasIgnore) {
        yield* fs
          .writeFileString(
            gitignore,
            ["node_modules", "package.json", "package-lock.json", "bun.lock", ".gitignore"].join("\n"),
          )
          .pipe(
            Effect.catchIf(
              (e) => e.reason._tag === "PermissionDenied",
              () => Effect.void,
            ),
          )
      }
    })

    const loadInstanceState = Effect.fn("Config.loadInstanceState")(
      function* (ctx: Pick<InstanceContext, "directory" | "worktree">, readOnly = false) {
        const auth = yield* authSvc.all().pipe(Effect.orDie)

        let result: Info = {}
        let trusted: Info = {}
        const overlays: { source: string; config: Info }[] = []
        const references = new Map<string, ConfigSecrets.Reference>()
        const authEnv: Record<string, string> = {}
        const consoleManagedProviders = new Set<string>()
        let activeOrgName: string | undefined

        const pluginScopeForSource = Effect.fnUntraced(function* (source: string) {
          if (source.startsWith("http://") || source.startsWith("https://")) return "global"
          if (source === "OPENCODE_CONFIG_CONTENT") return "local"
          if (FSUtil.contains(ctx.directory, source) || (ctx.worktree !== "/" && FSUtil.contains(ctx.worktree, source)))
            return "local"
          return "global"
        })

        const mergePluginOrigins = Effect.fnUntraced(function* (
          source: string,
          // mergePluginOrigins receives raw Specs from one config source, before provenance for this merge step
          // is attached.
          list: ConfigPluginV1.Spec[] | undefined,
          // Scope can be inferred from the source path, but some callers already know whether the config should
          // behave as global or local and can pass that explicitly.
          kind?: ConfigPlugin.Scope,
        ) {
          if (!list?.length) return
          const hit = kind ?? (yield* pluginScopeForSource(source))
          // Merge newly seen plugin origins with previously collected ones, then dedupe by plugin identity while
          // keeping the winning source/scope metadata for downstream installs, writes, and diagnostics.
          const plugins = ConfigPlugin.deduplicatePluginOrigins([
            ...(result.plugin_origins ?? []),
            ...list.map((spec) => ({ spec, source, scope: hit })),
          ])
          result.plugin = plugins.map((item) => item.spec)
          result.plugin_origins = plugins
        })

        const merge = (source: string, next: Loaded, options?: {
          readonly scope?: ConfigPlugin.Scope
          readonly trusted?: boolean
          readonly plugins?: boolean
        }) => {
          result = mergeConfigConcatArrays(result, next.config)
          if (options?.trusted) trusted = mergeConfig(trusted, next.config)
          else if (next.config.provider || next.config.mcp) overlays.push({ config: next.config, source })
          for (const [key, reference] of next.references) references.set(key, reference)
          return options?.plugins === false ? Effect.void : mergePluginOrigins(source, next.config.plugin, options?.scope)
        }

        for (const [key, value] of Object.entries(auth)) {
          if (value.type === "wellknown") {
            const url = key.replace(/\/+$/, "")
            authEnv[value.key] = value.token
            const wellknownURL = `${url}/.well-known/opencode`
            yield* Effect.logDebug("fetching remote config", { url: wellknownURL })
            const wellknown = yield* fetchRemoteJson(wellknownURL, undefined, ConfigV1.WellKnown, url)
            const remote = yield* Effect.promise(() =>
              substituteWellKnownRemoteConfig({
                value: wellknown.remote_config,
                dir: url,
                source: wellknownURL,
                env: authEnv,
              }),
            )
            const fetchedConfig = remote
              ? yield* Effect.gen(function* () {
                  yield* Effect.logDebug("fetching remote config", { url: remote.url })
                  const data = yield* fetchRemoteJson(remote.url, remote.headers, Schema.Json, url)
                  if (isRecord(data) && isRecord(data.config)) return data.config
                  if (isRecord(data)) return data
                  return yield* Effect.die(
                    new Error(`failed to decode remote config from ${remote.url}: expected object`),
                  )
                })
              : {}
            const remoteConfig = mergeConfig(isRecord(wellknown.config) ? wellknown.config : {}, fetchedConfig)
            if (!remoteConfig.$schema) remoteConfig.$schema = "https://opencode.ai/config.json"
            const source = wellknownURL
            const next = yield* loadConfig(
              JSON.stringify(remoteConfig),
              {
                dir: path.dirname(source),
                source,
              },
              { env: authEnv },
            )
            yield* merge(source, next, { scope: "global" })
            yield* Effect.logDebug("loaded remote config from well-known", { url })
          }
        }

        const global = readOnly || Object.keys(authEnv).length ? yield* loadGlobal(authEnv, readOnly) : yield* cachedGlobal
        yield* merge(Global.Path.config, global, { scope: "global", trusted: true })

        const explicitFile = Flag.OPENCODE_CONFIG
        if (explicitFile) {
          yield* merge(explicitFile, yield* loadFile(explicitFile, { env: authEnv, trusted: true, readOnly }), { trusted: true })
          yield* Effect.logDebug("loaded custom config", { path: explicitFile })
        }

        if (!Flag.OPENCODE_DISABLE_PROJECT_CONFIG) {
          for (const file of yield* ConfigPaths.files("opencode", ctx.directory).pipe(Effect.orDie)) {
            const selected = explicitFile !== undefined && path.resolve(file) === path.resolve(explicitFile)
            yield* merge(file, yield* loadFile(file, { env: authEnv, trusted: selected, readOnly }), { scope: "local", trusted: selected })
          }
        }

        result.agent = result.agent || {}
        result.mode = result.mode || {}
        result.plugin = result.plugin || []

        const directories = yield* ConfigPaths.directories(ctx.directory)

        if (Flag.OPENCODE_CONFIG_DIR) {
          yield* Effect.logDebug("loading config from OPENCODE_CONFIG_DIR", { path: Flag.OPENCODE_CONFIG_DIR })
        }

        const deps: Fiber.Fiber<void>[] = []

        for (const dir of directories) {
          if (dir.endsWith(".opencode") || dir === Flag.OPENCODE_CONFIG_DIR) {
            for (const file of ["opencode.json", "opencode.jsonc"]) {
              const source = path.join(dir, file)
              const selected = dir === Global.Path.config || dir === path.join(Global.Path.home, ".opencode") ||
                dir === Flag.OPENCODE_CONFIG_DIR || (explicitFile !== undefined && path.resolve(source) === path.resolve(explicitFile))
              yield* Effect.logDebug(`loading config from ${source}`)
              yield* merge(source, yield* loadFile(source, { env: authEnv, trusted: selected, readOnly }), { trusted: selected })
              result.agent ??= {}
              result.mode ??= {}
              result.plugin ??= []
            }
          }

          if (!readOnly) {
            yield* ensureGitignore(dir).pipe(Effect.orDie)

            const dep = yield* npmSvc
            .install(dir, {
              add: [
                {
                  name: "@opencode-ai/plugin",
                  version: InstallationLocal ? undefined : InstallationBaseVersion,
                },
              ],
            })
            .pipe(
              Effect.exit,
              Effect.tap((exit) =>
                Exit.isFailure(exit)
                  ? Effect.logWarning("background dependency install failed", { dir, error: String(exit.cause) })
                  : Effect.void,
              ),
              Effect.asVoid,
              Effect.forkDetach,
            )
            deps.push(dep)
          }

          result.command = mergeDeep(result.command ?? {}, yield* Effect.promise(() => ConfigCommand.load(dir)))
          result.agent = mergeDeep(result.agent ?? {}, yield* Effect.promise(() => ConfigAgent.load(dir)))
          result.agent = mergeDeep(result.agent ?? {}, yield* Effect.promise(() => ConfigAgent.loadMode(dir)))
          // Auto-discovered plugins under `.opencode/plugin(s)` are already local files, so ConfigPlugin.load
          // returns normalized Specs and we only need to attach origin metadata here.
          const list = yield* Effect.promise(() => ConfigPlugin.load(dir))
          yield* mergePluginOrigins(dir, list)
        }

        if (process.env.OPENCODE_CONFIG_CONTENT) {
          const source = "OPENCODE_CONFIG_CONTENT"
          const next = yield* loadConfig(process.env.OPENCODE_CONFIG_CONTENT, {
            dir: ctx.directory,
            source,
          }, { trusted: true })
          yield* merge(source, next, { scope: "local", trusted: true })
          yield* Effect.logDebug("loaded custom config from OPENCODE_CONFIG_CONTENT")
        }

        const activeAccount = Option.getOrUndefined(
          yield* accountSvc.active().pipe(Effect.catch(() => Effect.succeed(Option.none()))),
        )
        if (activeAccount?.active_org_id) {
          const accountID = activeAccount.id
          const orgID = activeAccount.active_org_id
          const url = activeAccount.url
          yield* Effect.gen(function* () {
            const [configOpt, tokenOpt] = yield* Effect.all(
              [accountSvc.config(accountID, orgID), accountSvc.token(accountID)],
              { concurrency: 2 },
            )
            if (!readOnly && Option.isSome(tokenOpt)) {
              process.env["OPENCODE_CONSOLE_TOKEN"] = tokenOpt.value
              yield* env.set("OPENCODE_CONSOLE_TOKEN", tokenOpt.value)
            }

            if (Option.isSome(configOpt)) {
              const source = `${url}/api/config`
              const next = yield* loadConfig(JSON.stringify(configOpt.value), {
                dir: path.dirname(source),
                source,
              })
              for (const providerID of Object.keys(next.config.provider ?? {})) {
                consoleManagedProviders.add(providerID)
              }
              yield* merge(source, next, { scope: "global" })
            }
          }).pipe(
            Effect.withSpan("Config.loadActiveOrgConfig"),
            Effect.catch((err) =>
              Effect.logDebug("failed to fetch remote account config", {
                error: err instanceof Error ? err.message : String(err),
              }),
            ),
          )
        }

        const managedDir = ConfigManaged.managedConfigDir()
        if (existsSync(managedDir)) {
          for (const file of ["opencode.json", "opencode.jsonc"]) {
            const source = path.join(managedDir, file)
            yield* merge(source, yield* loadFile(source, { readOnly }), { scope: "global" })
          }
        }

        // macOS managed preferences (.mobileconfig deployed via MDM) override everything
        const managed = yield* Effect.promise(() => ConfigManaged.readManagedPreferences())
        if (managed) {
          yield* merge(
            managed.source,
            yield* loadConfig(managed.text, {
              dir: path.dirname(managed.source),
              source: managed.source,
            }),
            { plugins: false },
          )
        }

        for (const [name, mode] of Object.entries(result.mode ?? {})) {
          result.agent = mergeDeep(result.agent ?? {}, {
            [name]: {
              ...mode,
              mode: "primary" as const,
            },
          })
        }

        if (Flag.OPENCODE_PERMISSION) {
          try {
            result.permission = mergeDeep(result.permission ?? {}, JSON.parse(Flag.OPENCODE_PERMISSION))
          } catch (err) {
            yield* Effect.logWarning("OPENCODE_PERMISSION contains invalid JSON, skipping", { err })
          }
        }

        if (result.tools) {
          const perms: Record<string, ConfigPermissionV1.Action> = {}
          for (const [tool, enabled] of Object.entries(result.tools)) {
            const action: ConfigPermissionV1.Action = enabled ? "allow" : "deny"
            if (tool === "write" || tool === "edit" || tool === "patch") {
              perms.edit = action
              continue
            }
            perms[tool] = action
          }
          result.permission = mergeDeep(perms, result.permission ?? {})
        }

        if (!result.username) {
          try {
            result.username = os.userInfo().username || "user"
          } catch (err) {
            yield* Effect.logWarning("failed to read system username, using fallback", { err })
            result.username = "user"
          }
        }

        if (result.autoshare === true && !result.share) {
          result.share = "auto"
        }

        if (Flag.OPENCODE_DISABLE_AUTOCOMPACT) {
          result.compaction = { ...result.compaction, auto: false }
        }
        if (Flag.OPENCODE_DISABLE_PRUNE) {
          result.compaction = { ...result.compaction, prune: false }
        }

        const inspect = ConfigSecrets.inspect(result, references)
        const overrides = ConfigSecrets.routeOverrides(trusted, result, overlays)
        const blocked = new Map<string, { kind: "provider" | "mcp"; id: string; override: ConfigSecrets.Override }>()
        const plan = ConfigSecrets.plan(result, references, (parts) => {
          const kind = parts[0]
          const id = parts[1]
          if ((kind !== "provider" && kind !== "mcp") || typeof id !== "string") return false
          const override = overrides[kind].get(id)
          if (!override) return false
          blocked.set(JSON.stringify([kind, id]), { kind, id, override })
          return true
        })
        const loggedProviderBlocks = new Set<string>()
        const mcpSecretIDs = new Set([...plan.live.values()].flatMap((ref) =>
          ref.path[0] === "mcp" && typeof ref.path[1] === "string" ? [ref.path[1]] : [],
        ))
        const runtime = yield* Effect.cached(Effect.gen(function* () {
          for (const entry of blocked.values()) {
            yield* warnBlockedSecret(entry.kind, entry.id, entry.override)
            if (entry.kind === "provider") loggedProviderBlocks.add(entry.id)
          }
          return yield* materialize(plan.runtime, plan.live)
        }))

        return {
          inspect,
          runtime,
          providerOverrides: overrides.provider,
          providerReferences: plan.providers,
          loggedProviderBlocks,
          mcpSecretIDs,
          directories,
          deps,
          consoleState: {
            consoleManagedProviders: Array.from(consoleManagedProviders),
            activeOrgName,
            switchableOrgCount: 0,
          },
        }
      },
      Effect.provideService(FSUtil.Service, fs),
    )

    const state = yield* InstanceState.make<State>(
      Effect.fn("Config.state")(function* (ctx) {
        return yield* loadInstanceState(ctx).pipe(Effect.orDie)
      }),
    )

    const get = Effect.fn("Config.get")(function* () {
      return yield* InstanceState.useEffect(state, (s) => s.runtime)
    })

    const inspect = Effect.fn("Config.inspect")(() => InstanceState.use(state, (s) => s.inspect))

    const inspectDirectory = Effect.fn("Config.inspectDirectory")(function* (directory: string) {
      const normalized = FSUtil.resolve(directory)
      return (yield* loadInstanceState({ directory: normalized, worktree: "/" }, true).pipe(Effect.orDie)).inspect
    })

    const providerSecretBlock = Effect.fn("Config.providerSecretBlock")(function* (providerID: string) {
      const current = yield* InstanceState.get(state)
      const override = current.providerOverrides.get(providerID)
      if (!override) return false
      if (!current.loggedProviderBlocks.has(providerID)) {
        current.loggedProviderBlocks.add(providerID)
        yield* warnBlockedSecret("provider", providerID, override)
      }
      return true
    })

    const providerSecretReferences = Effect.fn("Config.providerSecretReferences")((providerID: string) =>
      InstanceState.use(state, (s) => s.providerReferences.get(providerID) ?? []),
    )

    const mcpHasSecret = Effect.fn("Config.mcpHasSecret")((id: string) =>
      InstanceState.use(state, (s) => s.mcpSecretIDs.has(id)),
    )

    const directories = Effect.fn("Config.directories")(function* () {
      return yield* InstanceState.use(state, (s) => s.directories)
    })

    const getConsoleState = Effect.fn("Config.getConsoleState")(function* () {
      return yield* InstanceState.use(state, (s) => s.consoleState)
    })

    const waitForDependencies = Effect.fn("Config.waitForDependencies")(function* () {
      yield* InstanceState.useEffect(state, (s) =>
        Effect.forEach(s.deps, Fiber.join, { concurrency: "unbounded" }).pipe(Effect.asVoid),
      )
    })

    const update = Effect.fn("Config.update")(function* (config: Info) {
      const dir = yield* InstanceState.directory
      const file = path.join(dir, "config.json")
      const existing = yield* loadFile(file)
      const text = yield* readConfigFile(file)
      const original = text ? ConfigParse.jsonc(text, file) : writable(existing.config)
      const serialized = JSON.stringify(
        mergeDeep(isRecord(original) ? original : writable(existing.config), writable(config)),
        null,
        2,
      )
      // A project file never resolves references, so refuse to write one there.
      ConfigSecrets.prepare(serialized, file, "untrusted")
      yield* fs.writeFileString(file, serialized).pipe(Effect.orDie)
    })

    const invalidate = Effect.fn("Config.invalidate")(function* () {
      yield* invalidateGlobal
      yield* invalidateRuntimeGlobal
    })

    const updateGlobal = Effect.fn("Config.updateGlobal")(function* (config: Info) {
      const file = globalConfigFile()
      const before = (yield* readConfigFile(file)) ?? "{}"
      const patch = writableGlobal(config)

      let next: Info
      let changed: boolean
      if (!file.endsWith(".jsonc")) {
        const existing = ConfigParse.jsonc(before, file)
        ConfigParse.schema(ConfigV1.Info, ConfigV2Compat.lower(normalizeLoadedConfig(existing), file).value, file)
        const merged = mergeDeep(isRecord(existing) ? existing : {}, patch)
        const serialized = JSON.stringify(merged, null, 2)
        ConfigSecrets.prepare(serialized, file, "operator")
        next = yield* decodeConfig(merged, file)
        changed = serialized !== before
        if (changed) yield* fs.writeFileString(file, serialized).pipe(Effect.orDie)
      } else {
        const updated = patchJsonc(before, patch)
        ConfigSecrets.prepare(updated, file, "operator")
        next = yield* decodeConfig(ConfigParse.jsonc(updated, file), file)
        changed = updated !== before
        if (changed) yield* fs.writeFileString(file, updated).pipe(Effect.orDie)
      }

      if (changed) yield* invalidate()
      return { info: next, changed }
    })

    return Service.of({
      get,
      getGlobal,
      inspect,
      inspectGlobal,
      inspectDirectory,
      providerSecretBlock,
      providerSecretReferences,
      mcpHasSecret,
      getConsoleState,
      update,
      updateGlobal,
      invalidate,
      directories,
      waitForDependencies,
    })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [FSUtil.node, Auth.node, Account.node, Env.node, Npm.node, httpClient],
})

export * as Config from "./config"
