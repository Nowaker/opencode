import { Server } from "@/server/server"
import { InstanceRuntime } from "@/project/instance-runtime"
import { Rpc } from "@/util/rpc"
import { upgrade } from "@/cli/upgrade"
import { Config } from "@/config/config"
import { GlobalBus } from "@/bus/global"
import { ServerAuth } from "@/server/auth"
import { writeHeapSnapshot } from "node:v8"
import { Heap } from "@/cli/heap"
import { AppRuntime } from "@/effect/app-runtime"
import { Context, Effect, Option, Schema } from "effect"
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
import { AutoSwitch } from "@/session/auto-switch"
import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import type { SessionPause } from "@/session/pause"
import { SessionPrompt } from "@/session/prompt"
import { NotFoundError } from "@/storage/storage"
import { Workspace } from "@/control-plane/workspace"
import { WorkspaceAdapterRuntime } from "@/control-plane/workspace-adapter-runtime"
import { Global } from "@opencode-ai/core/global"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { ErrorRecord } from "@opencode-ai/core/observability/error-record"
import { StrayOutput } from "@opencode-ai/core/observability/stray-output"
import { ErrorReport } from "@opencode-ai/core/observability/error-report"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Watcher } from "@opencode-ai/core/filesystem/watcher"
import path from "path"
import { InstanceRef } from "@/effect/instance-ref"
import { ShellAdoption } from "@/tool/shell/adoption"
import { ShellHandoff } from "@/tool/shell/handoff"
import { InstanceStore } from "@/project/instance-store"
import { WorkerApprovedAction } from "@/owner/approved-action-worker"
import { StartupProgress } from "@/project/startup-progress"

Heap.start()

// The worker survives what it catches here, so a session is not lost to one
// bad promise; the record is what keeps the error from vanishing with it.
const errors = ErrorRecord.writer({
  file: path.join(Global.Path.log, "errors.jsonl"),
  process: "tui-worker",
  version: InstallationVersion,
})

// The worker shares the terminal the TUI draws on, and has nothing of its own to print there: a warning, console
// line or stray write goes to output.jsonl instead. --print-logs asks for log lines on stderr, so it keeps them.
if (process.env.OPENCODE_PRINT_LOGS !== "1")
  StrayOutput.install({
    record: ErrorRecord.writer({
      file: path.join(Global.Path.log, "output.jsonl"),
      process: "tui-worker",
      version: InstallationVersion,
      limit: StrayOutput.PER_MINUTE,
    }),
  })

// A caught error is still one the person should know about: a toast says so, at most every half minute.
let toastedAt = 0
function toastError(error: unknown) {
  const now = Date.now()
  if (now - toastedAt < 30_000) return
  toastedAt = now
  const message = error instanceof Error ? error.message : String(error)
  GlobalBus.emit("event", {
    directory: process.cwd(),
    payload: {
      type: "tui.toast.show",
      properties: {
        title: "Internal error",
        message: `${message.length > 200 ? `${message.slice(0, 200)}...` : message} (details in ${path.join(Global.Path.log, "errors.jsonl")})`,
        variant: "error",
        duration: 10_000,
      },
    },
  })
}

// The worker's own handlers decide that it survives, so the collector (OPENCODE_ERROR_REPORT_DSN) hears from them.
ErrorReport.install({ component: "opencode-worker", version: InstallationVersion, listen: false })

const onUnhandledRejection = (error: unknown) => {
  errors.record(error, "unhandledRejection")
  ErrorReport.capture(error, "onunhandledrejection", true)
  toastError(error)
}

const onUncaughtException = (error: Error) => {
  errors.record(error, "uncaughtException")
  ErrorReport.capture(error, "onuncaughtexception", true)
  toastError(error)
}

process.on("unhandledRejection", onUnhandledRejection)
process.on("uncaughtException", onUncaughtException)

// Subscribe to global events and forward them via RPC
GlobalBus.on("event", (event) => {
  Rpc.emit("global.event", event)
})

let server: Awaited<ReturnType<typeof Server.listen>> | undefined
let transport: "portless" | "listener" | "unconfigured" | "closed" | undefined

type PauseOrigin = Awaited<Extract<SessionPrompt.HumanSubmission, { pauseAction: unknown }>["origin"]>
// Pause actions under way whose key or click the TUI thread is still measuring.
const measuring = new Map<string, (origin: PauseOrigin) => void>()

type BashTarget = Parameters<typeof ShellHandoff.find>[0] & { readonly directory: string }

function withBashOwner<A>(
  input: BashTarget,
  act: (control: NonNullable<Effect.Success<ReturnType<typeof ShellHandoff.find>>>) => Effect.Effect<A>,
) {
  return AppRuntime.runPromise(
    Effect.gen(function* () {
      const store = yield* InstanceStore.Service
      const instance = yield* store.existing(input.directory)
      if (!instance) return
      const control = yield* ShellHandoff.find(input).pipe(Effect.provideService(InstanceRef, instance))
      if (control) return yield* act(control)
    }),
  )
}

/**
 * Follows the commands an earlier process left running for the session this one was opened on; nothing waits for it.
 * Loading a project keeps the owner busy, so that is left to whoever needs the project, or to a command that is there.
 */
function followCommands(sessionID: SessionID) {
  void AppRuntime.runPromise(
    Effect.gen(function* () {
      const adoption = yield* ShellAdoption.Service
      const store = yield* InstanceStore.Service
      const instance = yield* store.existing(process.cwd())
      if (instance) yield* adoption.open(sessionID).pipe(Effect.provideService(InstanceRef, instance))
      // A subagent's command can belong to another directory than its session's.
      for (const directory of yield* adoption.directories(sessionID))
        yield* store.provide({ directory }, adoption.open(sessionID))
    }),
  ).catch((error) => errors.record(error, "unhandledRejection"))
}

export const rpc = {
  enableStartupProgress(_: undefined) {
    StartupProgress.configure(FSUtil.resolve(process.cwd()), (event) => Rpc.emit("startup.progress", event))
  },
  enableApprovedActions(input: { directory: string }) {
    if (transport !== undefined && transport !== "portless") return false
    if (!path.isAbsolute(input.directory)) return false
    const directory = FSUtil.resolve(input.directory)
    if (directory !== FSUtil.resolve(process.cwd())) return false
    transport = "portless"
    return WorkerApprovedAction.configure({ directory, emit: (event) => Rpc.emit("approved-action.activity", event) })
  },
  approvedActionView(input: { sessionID?: string }) {
    if (transport !== "portless") return
    WorkerApprovedAction.view(Option.getOrUndefined(Schema.decodeUnknownOption(SessionID)(input.sessionID)))
  },
  approvedActionActivity(input: { sessionID: string }) {
    if (transport !== "portless") return
    return WorkerApprovedAction.activity(Schema.decodeUnknownSync(SessionID)(input.sessionID))
  },
  bindAutoSwitchOwner(input: { sessionID: string }) {
    const id = Schema.decodeUnknownSync(SessionID)(input.sessionID)
    const bound = AutoSwitch.bindOwner(id)
    if (bound) followCommands(id)
    return bound
  },
  bindSessionOwner(input: { sessionID: string }) {
    transport ??= "unconfigured"
    const id = Schema.decodeUnknownSync(SessionID)(input.sessionID)
    return AppRuntime.runPromise(
      Effect.gen(function* () {
        const owner = yield* AutoSwitch.Owner
        const bound = owner()
        if (bound !== undefined) return bound === id
        const sessions = yield* Session.Service
        const root = yield* sessions.get(id).pipe(Effect.catchIf(NotFoundError.isInstance, () => Effect.void))
        if (!root || root.parentID !== undefined) return false
        if (root.workspaceID !== undefined) {
          const workspaces = yield* Workspace.Service
          const workspace = yield* workspaces.get(root.workspaceID)
          if (!workspace) return false
          const instances = yield* InstanceStore.Service
          const target = yield* instances.provide({ directory: process.cwd() }, WorkspaceAdapterRuntime.target(workspace))
          if (target.type !== "local") return false
        }
        if (!AutoSwitch.bindOwner(id)) return false
        followCommands(id)
        return true
      }),
    )
  },
  async bashBackgroundAvailable(input: BashTarget) {
    return (await withBashOwner(input, (control) => Effect.sync(control.available))) === true
  },
  bashBackgroundMove(input: BashTarget) {
    return withBashOwner(input, (control) => control.move())
  },
  async fetch(input: {
    url: string
    method: string
    headers: Record<string, string>
    body?: string
    /** Set only by the TUI thread: a submission it proved a person made, or a pause action it is still measuring. */
    humanSubmission?:
      | { sessionID: string; messageID: string }
      | { sessionID: string; pauseAction: SessionPause.Action; measurement: string }
  }) {
    transport ??= "unconfigured"
    const submission = input.humanSubmission
    // Before any await: `pauseOrigin` for this request may be the next message.
    const proof: SessionPrompt.HumanSubmission | undefined =
      submission && "measurement" in submission
        ? {
            sessionID: submission.sessionID,
            pauseAction: submission.pauseAction,
            origin: new Promise((resolve) => measuring.set(submission.measurement, resolve)),
          }
        : submission
    const headers = { ...input.headers }
    const auth = ServerAuth.header()
    if (auth && !headers["authorization"] && !headers["Authorization"]) {
      headers["Authorization"] = auth
    }
    const request = new Request(input.url, {
      method: input.method,
      headers,
      body: input.body,
    })
    const response = await Server.Default().app.fetch(
      request,
      proof && Context.make(SessionPrompt.HumanSubmission, proof),
    )
    const body = await response.text()
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body,
    }
  },
  /** What the TUI thread measured of a pause action whose request it has already sent. */
  pauseOrigin(input: { measurement: string; origin?: PauseOrigin }) {
    measuring.get(input.measurement)?.(input.origin)
    measuring.delete(input.measurement)
  },
  snapshot() {
    const result = writeHeapSnapshot("server.heapsnapshot")
    return result
  },
  async server(input: { port: number; hostname: string; mdns?: boolean; cors?: string[] }) {
    if (transport === "portless" || transport === "closed") throw new TypeError("Worker cannot start a listener")
    transport = "listener"
    if (server) await server.stop(true)
    server = await Server.listen(input)
    return { url: server.url.toString() }
  },
  async checkUpgrade(input: { directory: string }) {
    transport ??= "unconfigured"
    await InstanceRuntime.load({ directory: input.directory })
    return upgrade().catch(() => undefined)
  },
  async reload() {
    await AppRuntime.runPromise(
      Effect.gen(function* () {
        const cfg = yield* Config.Service
        yield* cfg.invalidate()
        yield* disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true, reason: "reload" })
      }),
    )
  },
  async shutdown() {
    transport = "closed"
    WorkerApprovedAction.view(undefined)
    // Started first: the TUI stops waiting for this shutdown after a while, and must not then terminate a worker
    // whose watchers are still ending.
    const watchers = Watcher.watchers.closeAll(1000)
    try {
      await InstanceRuntime.disposeAllInstances("exit")
      if (server) await server.stop(true)
    } finally {
      // Disposal is refused while the owner is sealed, and the TUI terminates the worker then as well.
      await watchers
    }
    process.off("unhandledRejection", onUnhandledRejection)
    process.off("uncaughtException", onUncaughtException)
  },
}

Rpc.listen(rpc)
