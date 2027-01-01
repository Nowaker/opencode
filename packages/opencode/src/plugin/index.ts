import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { WorkerApprovedAction } from "@/owner/approved-action-worker"
import { OwnerQuiescence } from "@/owner/quiescence"
import { snapshotWorktree, snapshotWriters } from "@/snapshot/writers"
import type {
  Hooks,
  PluginInput,
  Plugin as PluginInstance,
  WorkspaceAdapter as PluginWorkspaceAdapter,
} from "@opencode-ai/plugin"
import { Config } from "@/config/config"
import { createOpencodeClient } from "@opencode-ai/sdk"
import { ServerAuth } from "@/server/auth"
import { CodexAuthPlugin } from "./openai/codex"
import { Session } from "@/session/session"
import { NamedError } from "@opencode-ai/core/util/error"
import { CopilotAuthPlugin } from "./github-copilot/copilot"
import { ModalPlugin } from "./modal/modal"
import { gitlabAuthPlugin as GitlabAuthPlugin } from "opencode-gitlab-auth"
import { PoeAuthPlugin } from "opencode-poe-auth"
import { CloudflareAIGatewayAuthPlugin, CloudflareWorkersAuthPlugin } from "./cloudflare"
import { AzureAuthPlugin } from "./azure"
import { DigitalOceanAuthPlugin } from "./digitalocean"
import { XaiAuthPlugin } from "./xai"
import { CerebrasPlugin } from "./cerebras"
import { SnowflakeCortexAuthPlugin } from "./snowflake-cortex"
import { Effect, Layer, Context } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { InstanceState } from "@/effect/instance-state"
import { errorMessage } from "@/util/error"
import { PluginLoader } from "./loader"
import { parsePluginSpecifier, readPluginId, readV1Plugin, resolvePluginId } from "./shared"
import { registerAdapter } from "@/control-plane/adapters"
import type { WorkspaceAdapter } from "@/control-plane/types"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstallationChannel } from "@opencode-ai/core/installation/version"
import { LiveEvents } from "@/session/live-events"
import { MessageHistory } from "@/session/message-history"
import { SessionID } from "@/session/schema"
import { SessionStatus } from "@/session/status"
import { realpathSync } from "node:fs"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { Filesystem } from "@/util/filesystem"
import { isRecord } from "@/util/record"
import { Busy } from "@/busy"
import { StartupProgress } from "@/project/startup-progress"

type State = {
  hooks: Hooks[]
}

// Hook names that follow the (input, output) => Promise<void> trigger pattern
type TriggerName = {
  [K in keyof Hooks]-?: NonNullable<Hooks[K]> extends (input: any, output: any) => Promise<void> ? K : never
}[keyof Hooks]

export interface Interface {
  readonly trigger: <
    Name extends TriggerName,
    Input = Parameters<Required<Hooks>[Name]>[0],
    Output = Parameters<Required<Hooks>[Name]>[1],
  >(
    name: Name,
    input: Input,
    output: Output,
  ) => Effect.Effect<Output>
  readonly list: () => Effect.Effect<Hooks[]>
  readonly init: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Plugin") {}

export function experimentalWebSocketsEnabled(input: { enabled: boolean; channel?: string }) {
  return input.enabled || ["local", "dev", "beta"].includes(input.channel ?? InstallationChannel)
}

// Built-in plugins that are directly imported (not installed from npm)
function internalPlugins(flags: RuntimeFlags.Info): PluginInstance[] {
  return [
    // Temporary rollout: pre-release builds use WebSockets by default; releases require explicit opt-in.
    (input) =>
      CodexAuthPlugin(input, {
        experimentalWebSockets: experimentalWebSocketsEnabled({ enabled: flags.experimentalWebSockets }),
      }),
    CopilotAuthPlugin,
    ModalPlugin,
    GitlabAuthPlugin,
    PoeAuthPlugin,
    CloudflareWorkersAuthPlugin,
    CloudflareAIGatewayAuthPlugin,
    AzureAuthPlugin,
    DigitalOceanAuthPlugin,
    SnowflakeCortexAuthPlugin,
    XaiAuthPlugin,
    CerebrasPlugin,
  ]
}

function isServerPlugin(value: unknown): value is PluginInstance {
  return typeof value === "function"
}

function getServerPlugin(value: unknown) {
  if (isServerPlugin(value)) return value
  if (!value || typeof value !== "object" || !("server" in value)) return
  if (!isServerPlugin(value.server)) return
  return value.server
}

function legacyPluginID(entry: unknown) {
  try {
    const id: unknown = isRecord(entry) ? Object.getOwnPropertyDescriptor(entry, "id")?.value : undefined
    return typeof id === "string" && id.trim() ? id.trim() : undefined
  } catch {
    return undefined
  }
}

function getLegacyPlugins(mod: Record<string, unknown>) {
  const seen = new Set<unknown>()
  const result: { readonly server: PluginInstance; readonly id?: string }[] = []

  for (const entry of Object.values(mod)) {
    if (seen.has(entry)) continue
    seen.add(entry)
    const plugin = getServerPlugin(entry)
    if (!plugin) throw new TypeError("Plugin export is not a function")
    result.push({ server: plugin, id: legacyPluginID(entry) })
  }

  return result
}

const omoNames = new Set(["oh-my-openagent", "oh-my-opencode", "@oh-my-opencode/omo-opencode"])
type IdleIdentity = "omo" | "other" | "unknown"

async function idleIdentity(load: PluginLoader.Loaded, id?: string): Promise<IdleIdentity> {
  if (id && omoNames.has(id)) return "omo"
  if (load.source === "npm") {
    const name = load.pkg?.json.name
    if (typeof name === "string" && name.trim()) return omoNames.has(name.trim()) ? "omo" : "other"
    return id ? "other" : "unknown"
  }

  try {
    // The configured target's manifest may belong to the directory containing a symlink, not its loaded entry.
    const entry = fileURLToPath(load.entry)
    const resolved = typeof Bun === "undefined" ? entry : Bun.resolveSync(entry, dirname(entry))
    const start = dirname(realpathSync(resolved))
    for await (const file of Filesystem.up({ targets: ["package.json"], start })) {
      const pkg = await Filesystem.readJson<unknown>(file)
      if (isRecord(pkg) && typeof pkg.name === "string" && pkg.name.trim())
        return omoNames.has(pkg.name.trim()) ? "omo" : "other"
    }
  } catch {
    return "unknown"
  }
  return id ? "other" : "unknown"
}

type InvokePlugin = (identity: IdleIdentity, name: string, invoke: (input: PluginInput) => Promise<Hooks>) => Promise<Hooks>

// The plugin each hooks object came from, so a hook's busy span can say whose code is running.
const pluginNames = new WeakMap<Hooks, string>()

function pluginName(load: PluginLoader.Loaded, id?: string) {
  if (id) return id
  const name = load.pkg?.json.name
  if (typeof name === "string" && name.trim()) return name.trim()
  return load.spec.split(/[\\/]/).filter(Boolean).at(-1) ?? load.spec
}

async function applyPlugin(load: PluginLoader.Loaded, invoke: InvokePlugin, hooks: Hooks[]) {
  const plugin = readV1Plugin(load.mod, load.spec, "server", "detect")
  if (plugin) {
    const id = readPluginId(plugin.id, load.spec)
    await resolvePluginId(load.source, load.spec, load.target, id, load.pkg)
    const server = getServerPlugin(plugin)
    if (!server) throw new TypeError(`Plugin ${load.spec} has no callable server`)
    const result = await invoke(await idleIdentity(load, id), pluginName(load, id), (input) =>
      Reflect.apply(server, plugin, [input, load.options]),
    )
    pluginNames.set(result, pluginName(load, id))
    hooks.push(result)
    return
  }

  const servers = getLegacyPlugins(load.mod)
  for (const { server, id } of servers) {
    const result = await invoke(await idleIdentity(load, id), pluginName(load, id), (input) => server(input, load.options))
    pluginNames.set(result, pluginName(load, id))
    hooks.push(result)
  }
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const config = yield* Config.Service
    const flags = yield* RuntimeFlags.Service
    const sessions = yield* Session.Service
    const live = yield* LiveEvents.Service
    const status = yield* SessionStatus.Service
    const { db } = yield* Database.Service

    const state = yield* InstanceState.make<State>(
      Effect.fn("Plugin.state")(function* (ctx) {
        const trace = yield* StartupProgress.Current
        const progress = trace?.directory === ctx.directory ? trace : undefined
        const hooks: Hooks[] = []
        let initialized = false
        let disposing = false
        let trustworthyLoad = true
        let teardownComplete = false
        let omoInvocations = 0
        let identifiedInvocations = true
        // Why this instance can never prove its background work idle, for whoever asks it to.
        const unaccounted: string[] = []
        let omoHooks: Hooks | undefined
        const omoIdle = yield* Effect.acquireRelease(
          Effect.sync(OwnerQuiescence.openOmoIdleSlot),
          (slot) => Effect.sync(() => slot.close(initialized && trustworthyLoad && teardownComplete)),
        )
        const bridge = yield* EffectBridge.make()
        const lifetime = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (controller) => Effect.sync(() => controller.abort()),
        )
        let unsubscribe = Effect.void
        let abortBeforeDispose = false
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            disposing = true
            const hadOmoReporter = omoIdle.hasReporter()
            omoIdle.beginClose()
            if (abortBeforeDispose) lifetime.abort()
            let omoDisposed = false
            const disposed = yield* Effect.forEach(hooks, (hook) =>
              Effect.tryPromise({
                try: async () => {
                  const dispose = hook.dispose
                  if (dispose == null) return
                  await Reflect.apply(dispose, hook, [])
                  if (hook === omoHooks) omoDisposed = true
                },
                catch: errorMessage,
              }).pipe(
                Effect.tapError((error) => Effect.logError("plugin dispose hook failed", { error })),
                Effect.option,
              ),
            )
            const accounted = identifiedInvocations && (omoInvocations === 0 ||
              (omoInvocations === 1 && hadOmoReporter && omoDisposed))
            return accounted && disposed.every((result) => result._tag === "Some")
          }).pipe(
            Effect.ensuring(Effect.suspend(() => unsubscribe)),
            Effect.tap((succeeded) => Effect.sync(() => { teardownComplete = succeeded })),
          ),
        )

        function publishPluginError(message: string) {
          bridge.fork(events.publish(Session.Event.Error, { error: new NamedError.Unknown({ message }).toObject() }))
        }

        const { Server } = yield* Effect.promise(() => import("../server/server"))
        const { markExactResubmitOwnerRequest } = yield* Effect.promise(() => import("../owner/exact-resubmit-request"))

        const serverUrl = Server.url
        // One client for every plugin of this instance. OMO and Vibeterm find each other's registrations by its identity
        // (`__vibetermContinuationConsumersV1`); with a client per plugin, Vibeterm refuses every question answer.
        const client = createOpencodeClient({
          baseUrl: serverUrl?.toString() ?? "http://localhost:4096",
          directory: ctx.directory,
          headers: ServerAuth.headers(),
          ...(serverUrl ? {} : {
            fetch: async (request: Request) => Server.Default().app.fetch(markExactResubmitOwnerRequest(request)),
          }),
        })
        const cfg = yield* config.get()
        const executeHistory = MessageHistory.make({ db, events, live, status, signal: lifetime.signal })
        const approvedAction = WorkerApprovedAction.forPlugin({ ctx, db, bridge, signal: lifetime.signal, sessions, status })
        abortBeforeDispose = approvedAction !== undefined
        // The `task` tool whose subtasks a session's saved picks apply to. SessionTools takes the last registered tool
        // with a given ID, and server plugins come last.
        const pickingTask = (directory: string) => {
          if (!initialized || disposing) return
          try {
            if (realpathSync(directory) !== ctx.directory) return
          } catch {
            return
          }
          if (!hooks.some((hook) => typeof hook["experimental.task.modelPick.resolve"] === "function")) return
          const task = hooks.findLast((hook) => hook.tool && Object.prototype.propertyIsEnumerable.call(hook.tool, "task"))?.tool?.task
          return task?.taskModelDefault === 2 && typeof task.taskModelRows === "function" ? task : undefined
        }
        const makeInput = (ownerQuiescence: NonNullable<PluginInput["ownerQuiescence"]>): PluginInput => ({
          promptOrigin: 1,
          ...(process.platform === "win32" ? {} : { shellJobs: 1 as const }),
          transformHistoricalPrompts: 1,
          taskModelDefaults: {
            version: 2,
            supported: async (directory) => pickingTask(directory) !== undefined,
            rows: async ({ directory, sessionID }) => pickingTask(directory)?.taskModelRows?.({ sessionID }),
          },
          ownerQuiescence,
          ...(approvedAction && { approvedAction }),
          messageHistory: {
            version: 1,
            execute: (request, isHumanTurn) => bridge.promise(executeHistory(request, isHumanTurn)),
          },
          liveEvents: {
            open: ({ sessionID, signal }) =>
              bridge.promise(
                live.open(
                  { sessionID, signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal },
                  Effect.gen(function* () {
                    const id = SessionID.make(sessionID)
                    const session = yield* sessions.get(id)
                    const directory = yield* Effect.try({
                      try: () => realpathSync(session.directory),
                      catch: () => new LiveEvents.DirectoryError(404, "Session directory is unavailable"),
                    })
                    if (directory !== ctx.directory)
                      return yield* Effect.fail(new LiveEvents.DirectoryError(409, "Session belongs to another instance"))
                    return { messages: yield* sessions.messages({ sessionID: id }), status: yield* status.get(id) }
                  }),
                ),
              ),
          },
          client,
          project: ctx.project,
          worktree: ctx.worktree,
          directory: ctx.directory,
          experimental_workspace: {
            register(type: string, adapter: PluginWorkspaceAdapter) {
              registerAdapter(ctx.project.id, type, adapter as WorkspaceAdapter)
            },
          },
          get serverUrl() {
            return Server.url
          },
          // @ts-expect-error
          $: typeof Bun === "undefined" ? undefined : Bun.$,
        })
        const input = makeInput(omoIdle.control)
        const omoInput = makeInput({ ...omoIdle.control, omoIdleV1: omoIdle.participant })
        const invokePlugin: InvokePlugin = async (identity, name, invoke) => {
          if (identity === "unknown") {
            identifiedInvocations = false
            unaccounted.push(`plugin ${name} has neither an id nor a package.json that names it`)
          }
          if (identity !== "omo" || ++omoInvocations > 1) return invoke(input)
          const result = await invoke(omoInput)
          omoHooks = result
          return result
        }

        let builtInNumber = 0
        for (const plugin of flags.disableDefaultPlugins ? [] : internalPlugins(flags)) {
          const init = yield* Effect.tryPromise({
            try: () => OwnerQuiescence.runPromise(() => plugin(input)),
            catch: errorMessage,
          }).pipe(
            StartupProgress.track(progress, `Initialize built-in plugin ${++builtInNumber}`),
            Effect.tapError((error) => Effect.logError("failed to load internal plugin", { name: plugin.name, error })),
            Effect.option,
          )
          if (init._tag === "Some") {
            pluginNames.set(init.value, plugin.name || "internal")
            hooks.push(init.value)
          }
        }

        const plugins = flags.pure ? [] : (cfg.plugin_origins ?? [])
        if (flags.pure && cfg.plugin_origins?.length) {
        }
        if (plugins.length)
          yield* config.waitForDependencies().pipe(StartupProgress.track(progress, "Wait for plugin dependencies"))

        const loaded = yield* OwnerQuiescence.promise(() =>
          PluginLoader.loadExternal({
            items: plugins,
            kind: "server",
            progress:
              progress &&
              ((stage, number, retry) => progress.start(`${stage} external plugin ${number}${retry ? " (retry)" : ""}`)),
            report: {
              start(candidate) {},
              missing(candidate, _retry, message) {},
              error(candidate, _retry, stage, error, resolved) {
                const spec = candidate.plan.spec
                if (stage === "load") {
                  trustworthyLoad = false
                  unaccounted.push(`plugin ${spec} failed to load`)
                }
                const cause = error instanceof Error ? (error.cause ?? error) : error
                const message = stage === "load" ? errorMessage(error) : errorMessage(cause)

                if (stage === "install") {
                  const parsed = parsePluginSpecifier(spec)
                  publishPluginError(`Failed to install plugin ${parsed.pkg}@${parsed.version}: ${message}`)
                  return
                }

                if (stage === "compatibility") {
                  publishPluginError(`Plugin ${spec} skipped: ${message}`)
                  return
                }

                if (stage === "entry") {
                  publishPluginError(`Failed to load plugin ${spec}: ${message}`)
                  return
                }

                publishPluginError(`Failed to load plugin ${spec}: ${message}`)
              },
            },
          }),
        ).pipe(StartupProgress.track(plugins.length ? progress : undefined, "Load external plugins"))
        let applyNumber = 0
        for (const load of loaded) {
          if (!load) continue

          // Keep plugin execution sequential so hook registration and execution
          // order remains deterministic across plugin runs.
          yield* Effect.tryPromise({
            try: () => OwnerQuiescence.runPromise(() => applyPlugin(load, invokePlugin, hooks)),
            catch: (err) => {
              trustworthyLoad = false
              unaccounted.push(`plugin ${load.spec} failed to start`)
              const message = errorMessage(err)
              return message
            },
          }).pipe(
            StartupProgress.track(progress, `Apply external plugin ${++applyNumber}`),
            Effect.tapError((error) => Effect.logError("failed to load plugin", { path: load.spec, error })),
            Effect.catch(() => {
              // TODO: make proper events for this
              // events.publish(Session.Event.Error, {
              //   error: new NamedError.Unknown({
              //     message: `Failed to load plugin ${load.spec}: ${message}`,
              //   }).toObject(),
              // })
              return Effect.void
            }),
          )
        }

        // Notify plugins of current config
        let configNumber = 0
        for (const hook of hooks) {
          const number = ++configNumber
          yield* Effect.tryPromise({
            try: () =>
              OwnerQuiescence.runPromise(() => {
                const callback = hook.config
                if (callback == null) return Promise.resolve()
                const end = progress?.start(`Configure plugin ${number}`)
                if (!end) return Promise.resolve(Reflect.apply(callback, hook, [cfg]))
                try {
                  return Promise.resolve(Reflect.apply(callback, hook, [cfg])).then(
                    () => end("ok"),
                    (error: unknown) => {
                      end("error")
                      throw error
                    },
                  )
                } catch (error) {
                  end("error")
                  throw error
                }
              }),
            catch: errorMessage,
          }).pipe(
            Effect.tapError((error) => Effect.logError("plugin config hook failed", { error })),
            Effect.ignore,
          )
        }

        unsubscribe = yield* events.listen((event) => {
          if (event.location?.directory !== ctx.directory) return Effect.void
          return Effect.sync(() => {
            for (const hook of hooks) {
              if (!hook.event) continue
              void OwnerQuiescence.whenReleased(() =>
                Busy.within(
                  "plugin.event",
                  { detail: `${event.type} · ${pluginNames.get(hook) ?? "plugin"}`, quiet: true },
                  async () => hook["event"]?.({ event: { id: event.id, type: event.type, properties: event.data } as any }),
                ),
              )
            }
          })
        })
        initialized = true
        if (omoInvocations !== 1)
          unaccounted.push(omoInvocations ? `OMO is loaded ${omoInvocations} times` : "OMO is not loaded")
        if (unaccounted.length) omoIdle.withhold(unaccounted.join("; "))
        else omoIdle.ready()

        return { hooks }
      }),
    )

    const trigger = Effect.fn("Plugin.trigger")(function* <
      Name extends TriggerName,
      Input = Parameters<Required<Hooks>[Name]>[0],
      Output = Parameters<Required<Hooks>[Name]>[1],
    >(name: Name, input: Input, output: Output) {
      if (!name) return output
      const s = yield* InstanceState.get(state)
      const worktree =
        name === "tool.execute.before" || name === "tool.execute.after" || name === "shell.env"
          ? snapshotWorktree(yield* InstanceState.context)
          : undefined
      for (const hook of s.hooks) {
        const fn = hook[name] as any
        if (!fn) continue
        const invoke = async () => fn(input, output)
        const detail = `${name} · ${pluginNames.get(hook) ?? "plugin"}`
        const work = worktree === undefined ? invoke : () => snapshotWriters.runPromise(worktree, invoke)
        // The tail observer owns no workspace resources. Text completion and failed-step hooks keep their own owner limits.
        const run = name === "experimental.chat.request.tail"
          ? Effect.promise(invoke)
          : name === "experimental.text.complete"
            ? OwnerQuiescence.limitedHook(invoke, detail)
            : name === "experimental.session.step.failed" || name === "experimental.session.step.retry"
              ? OwnerQuiescence.toolCall(work, name)
              : OwnerQuiescence.promise(work)
        yield* run.pipe(Busy.track("plugin.hook", { detail }))
      }
      return output
    })

    const list = Effect.fn("Plugin.list")(function* () {
      const s = yield* InstanceState.get(state)
      return s.hooks
    })

    const init = Effect.fn("Plugin.init")(function* () {
      yield* InstanceState.get(state)
    })

    return Service.of({ trigger, list, init })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [EventV2Bridge.node, Config.node, RuntimeFlags.node, Session.node, LiveEvents.node, SessionStatus.node, Database.node],
})

export * as Plugin from "."
