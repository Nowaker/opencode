export * as BackgroundActivity from "./activity"

import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { BackgroundActivityEvent } from "@opencode-ai/schema/background-activity"
import { SessionCompactionEvent } from "@opencode-ai/schema/session-compaction-event"
import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import { Context, Effect, Fiber, Layer, Option, Schema, Scope } from "effect"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Plugin } from "@/plugin"
import { MessageV2 } from "@/session/message-v2"
import { SessionPrompt } from "@/session/prompt"
import { SessionRunState } from "@/session/run-state"
import { MessageID, SessionID } from "@/session/schema"
import { ToolBackground } from "@/tool/background"
import { ShellID } from "@/tool/shell/id"
import { ShellJobRecord } from "@/tool/shell/job-record"
import { BackgroundJob } from "./job"

export interface Interface {
  /** What runs for the session outside its turn: its own commands and whatever plugins run. */
  readonly list: (sessionID: SessionID) => Effect.Effect<BackgroundActivityEvent.Item[]>
  /**
   * Changes what an item's result does, which is its owner's to change until the result is handed over. Of a queued
   * result stored in the session it makes one that starts a turn. Undefined when no owner knows the item.
   */
  readonly setWake: (input: {
    sessionID: SessionID
    id: string
    wake: BackgroundActivityEvent.Wake
  }) => Effect.Effect<
    BackgroundActivityEvent.Switched | undefined,
    Effect.Error<ReturnType<SessionPrompt.Interface["sendNow"]>>
  >
  /**
   * A person is about to stop these by name, so their ends are no news to them: they start no turn, unless the person had
   * switched one to do so. Leaves an item alone whose later run than the one named goes on.
   */
  readonly quiet: (sessionID: SessionID, calls: ReadonlyMap<string, string | undefined>) => Effect.Effect<void>
  /** What still runs beside `known`, which opencode found itself: monitors, subagents in a queue and the like. */
  readonly running: (
    sessionID: SessionID,
    known: readonly ToolBackground.Running[],
  ) => Effect.Effect<ToolBackground.Running[]>
  /**
   * Stops what opencode found no running job for: a command nobody follows right after a restart, and what plugins run.
   * Answers for every ID. One that comes with a run stops nothing once a later run goes on.
   */
  readonly stop: (sessionID: SessionID, calls: ReadonlyMap<string, string | undefined>) => Effect.Effect<Stopped[]>
  /** Tells viewers to list the session's items again. */
  readonly changed: (sessionID: SessionID) => Effect.Effect<void>
}

export interface Stopped extends ToolBackground.Running {
  /** False when it was only told to stop, when nobody could, and when nobody knows. */
  readonly ended: boolean
  /** Nobody knows this ID: it ended before and is forgotten, or never was the session's. */
  readonly unknown?: true
  /** The run that was meant is over and a later one goes on, which was left alone. */
  readonly continued?: true
}

export class Service extends Context.Service<Service, Interface>()("@opencode/BackgroundActivity") {}

/** How many sessions' read results are remembered, and how many of each: more than all owners together list. */
const READ_SESSIONS = 50
const READ_RESULTS = 1_000

const isInSession = Schema.is(Schema.Struct({ sessionID: Schema.String }))
const isStep = Schema.is(
  Schema.Struct({
    info: Schema.Struct({ id: Schema.String, role: Schema.Literal("assistant"), finish: Schema.optional(Schema.String) }),
  }),
)

/** What is known of a session whose items were listed. */
type Listed = {
  /** The results the model has read. Their owners cannot tell, and keep listing them for a while. */
  readonly read: Set<string>
  /** The oldest listed result it has not. */
  waiting?: string
  /** The step viewers were last told about, which may have read that one. */
  step?: string
  /** The calls a stop had left running when viewers were last told or listed them. */
  left: string
}
const textOf = (value: unknown) => (typeof value === "string" ? value : undefined)
/** The job type of the engine's own subagents, whose jobs are named after their sessions. */
const TaskID = "task"
const isItem = Schema.is(BackgroundActivityEvent.Item)
const isActive = (item: BackgroundActivityEvent.Item) => item.status === "running" || item.status === "paused"
/** The engine's own `task` tool tells its parent how a subagent ended by starting a turn, which nobody can switch. */
const subagentOf = (job: BackgroundJob.Info, known: readonly BackgroundActivityEvent.Item[]): BackgroundActivityEvent.Item[] =>
  job.type !== TaskID || job.status !== "running" || known.some((item) => item.childSessionID === job.id)
    ? []
    : [
        {
          id: job.id,
          tool: job.type,
          title: job.title ?? "",
          childSessionID: SessionID.make(job.id),
          startedAt: job.started_at,
          status: "running",
          wake: "turn",
          wakeFixed: true,
        },
      ]
const callOf = (item: BackgroundActivityEvent.Item): ToolBackground.Running => ({
  id: item.id,
  tool: item.tool,
  command: ToolBackground.oneLine(item.title),
  leftByStop: false,
  ...(item.childSessionID ? { childSessionID: item.childSessionID } : {}),
  ...(item.run ? { run: item.run } : {}),
})

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const jobs = yield* BackgroundJob.Service
    const plugin = yield* Plugin.Service
    const events = yield* EventV2Bridge.Service
    const prompt = yield* SessionPrompt.Service
    const runs = yield* SessionRunState.Service
    const database = yield* Database.Service

    const scope = yield* Scope.Scope
    const sessions = new Map<string, Listed>()
    const listedIn = (sessionID: SessionID) => {
      const listed: Listed = sessions.get(sessionID) ?? { read: new Set(), left: "" }
      sessions.delete(sessionID)
      sessions.set(sessionID, listed)
      for (const old of [...sessions.keys()].slice(0, Math.max(0, sessions.size - READ_SESSIONS))) sessions.delete(old)
      return listed
    }
    // Whether an event may change what is listed for its session, so viewers need no other event than `Changed`.
    const alters = (sessionID: string, event: { readonly type: string; readonly data: unknown }) => {
      switch (event.type) {
        case ShellBackgroundEvent.Started.type:
        case ShellBackgroundEvent.Exited.type:
          return true
        // An undo can take back the step that read a result, and a compaction moves what it holds back.
        case SessionV1.Event.MessageRemoved.type:
        case SessionCompactionEvent.Compacted.type:
          return sessions.delete(sessionID)
        case SessionV1.Event.MessageUpdated.type: {
          const listed = sessions.get(sessionID)
          if (listed?.waiting === undefined || !isStep(event.data) || event.data.info.id < listed.waiting) return false
          // A step is updated often. It reads a result as it begins, a summary as it finishes.
          const step = `${event.data.info.id}:${event.data.info.finish}`
          if (listed.step === step) return false
          listed.step = step
          return true
        }
      }
      return false
    }
    // A stop and the turn after it change what the ends of calls that moved by themselves do. Both are followed by events
    // of the session, such as its status.
    const leaves = (sessionID: string) => {
      const listed = sessions.get(sessionID)
      const left = ToolBackground.leftIn(sessionID).join()
      if (!listed || listed.left === left) return false
      listed.left = left
      return true
    }
    const unsubscribe = yield* events.listen((event) =>
      Effect.suspend(() => {
        if (!isInSession(event.data)) return Effect.void
        const left = leaves(event.data.sessionID)
        if (!alters(event.data.sessionID, event) && !left) return Effect.void
        // Not in the publication this listens to: that one holds the session's fence, which a live view may wait for.
        return events
          .publish(
            BackgroundActivityEvent.Changed,
            { sessionID: SessionID.make(event.data.sessionID) },
            event.location ? { location: event.location } : undefined,
          )
          .pipe(Effect.forkIn(scope), Effect.asVoid)
      }),
    )
    yield* Effect.addFinalizer(() => unsubscribe)

    const list = Effect.fn("BackgroundActivity.list")(function* (sessionID: SessionID) {
      const own = (yield* jobs.list()).filter(
        (job) =>
          (job.status === "running" || job.status === "cancelled") &&
          job.metadata?.background === true &&
          job.metadata.parentSessionId === sessionID,
      )
      const calls = (yield* Effect.forEach(
        own.filter((job) => job.type === ShellID.ToolID || job.type === ToolBackground.JOB_TYPE),
        Effect.fnUntraced(function* (job) {
          const record = yield* ShellJobRecord.find(job.id)
          // A command that may outlive its opencode can run on for a while after its job was cancelled.
          if (job.status === "cancelled" && record?.state !== "stopping") return []
          const moved = job.type === ToolBackground.JOB_TYPE
          const item: BackgroundActivityEvent.Item = {
            id: job.id,
            tool: (moved && textOf(job.metadata?.tool)) || job.type,
            title: (moved && textOf(job.metadata?.title)) || (job.title ?? ""),
            // The job of a command followed again after a restart began with that restart, that of another call as it moved.
            startedAt: record?.startedAt ?? (typeof job.metadata?.startedAt === "number" ? job.metadata.startedAt : job.started_at),
            status: "running",
            // What was chosen before it was told to stop goes out with its end.
            ...(record?.state === "stopping" || record?.state === "ended" ? { wakeFixed: true } : {}),
          }
          return [item]
        }),
      )).flat()
      const leftByStop = ToolBackground.leftIn(sessionID)
      listedIn(sessionID).left = leftByStop.join()
      const output = yield* plugin.trigger("background.list", { sessionID, leftByStop }, { items: calls })
      const valid = output.items.filter(isItem)
      const items = yield* Effect.forEach(
        [...valid, ...own.flatMap((job) => subagentOf(job, valid))],
        Effect.fnUntraced(function* (item): Effect.fn.Return<BackgroundActivityEvent.Item> {
          const run = item.childSessionID && isActive(item) ? yield* runs.current(item.childSessionID) : undefined
          return run ? { ...item, run } : item
        }),
      )
      if (valid.length < output.items.length)
        yield* Effect.logWarning("a plugin listed malformed background items", {
          sessionID,
          dropped: output.items.length - valid.length,
        })
      const listed = listedIn(sessionID)
      const read = listed.read
      const waiting = items.flatMap(({ resultMessageID: id }) => (id === undefined || read.has(id) ? [] : [id]))
      if (waiting.length === 0) {
        listed.waiting = undefined
        return items.filter(({ resultMessageID: id }) => id === undefined)
      }
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
        Effect.provideService(Database.Service, database),
        Effect.orDie,
      )
      for (const id of waiting) if (MessageV2.isRead(history, id)) read.add(id)
      listed.waiting = waiting.filter((id) => !read.has(id)).toSorted()[0]
      for (const old of [...read].slice(0, Math.max(0, read.size - READ_RESULTS))) read.delete(old)
      return items.flatMap((item): BackgroundActivityEvent.Item[] => {
        const { wakeFixed: _fixed, ...rest } = item
        if (item.resultMessageID === undefined) return [item]
        if (read.has(item.resultMessageID)) return []
        const info = history.find(({ info }) => info.id === item.resultMessageID)?.info
        // A queued result may still start a turn, since that only means starting one now.
        const queued = item.wake === "queue" && info?.role === "user" && info.noReply === true
        return [queued || item.wake === undefined ? rest : { ...rest, wake: "turn", wakeFixed: true }]
      })
    })

    const changed = Effect.fn("BackgroundActivity.changed")(function* (sessionID: SessionID) {
      yield* events.publish(BackgroundActivityEvent.Changed, { sessionID })
    })

    const setWake: Interface["setWake"] = Effect.fn("BackgroundActivity.setWake")(function* (input) {
      const item = (yield* list(input.sessionID)).find((item) => item.id === input.id)
      if (item?.wake && (item.wakeFixed || (item.resultMessageID !== undefined && item.wake === input.wake)))
        return { wake: item.wake, late: item.wake !== input.wake }
      if (item?.wake && item.resultMessageID !== undefined) {
        const late = yield* prompt.sendNow(input.sessionID, MessageID.make(item.resultMessageID)).pipe(
          Effect.as(false),
          // A step has read it already.
          Effect.catchTag("SessionSendNowRefusedError", (error) =>
            error.reason === "empty" ? Effect.succeed(true) : Effect.fail(error),
          ),
        )
        yield* changed(input.sessionID)
        return { wake: "turn", late }
      }
      // The record of a command that may outlive its opencode decides first, so whoever follows the command next and
      // the notice of its end go by the same choice.
      if (item?.wake && item.tool === ShellID.ToolID && (yield* ShellJobRecord.find(item.id))) {
        const kept = yield* Effect.try({
          try: () => ShellJobRecord.setWake(input.id, input.wake),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("what a command's result does could not be stored for a restart", {
              id: input.id,
              error,
            }).pipe(Effect.as(true)),
          ),
        )
        if (!kept) return { wake: item.wake, late: item.wake !== input.wake }
      }
      const unanswered: { wake?: BackgroundActivityEvent.Wake; late?: boolean } = {}
      const output = yield* plugin.trigger("background.wake", input, unanswered)
      if (output.wake === undefined) return
      yield* changed(input.sessionID)
      return { wake: output.wake, late: output.late === true }
    })

    const quiet: Interface["quiet"] = Effect.fn("BackgroundActivity.quiet")(function* (sessionID, calls) {
      // A turn too many is better than a stop that stops nothing, so whatever fails here is only logged.
      const items = calls.values().some((run) => run !== undefined)
        ? yield* list(sessionID).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("a stop could not list the background items", { sessionID, cause }).pipe(Effect.as([])),
            ),
          )
        : []
      for (const [id, run] of calls) {
        const now = items.find((item) => item.id === id)?.run
        if (run !== undefined && now !== undefined && now !== run) continue
        yield* Effect.gen(function* () {
          if ((yield* jobs.get(id))?.metadata?.parentSessionId === sessionID) ShellJobRecord.keepQuiet(id)
          yield* plugin.trigger("background.wake", { sessionID, id, wake: "queue", stop: true }, {})
        }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("the owner of a background item was not told of its stop", { id, cause })),
        )
      }
      if (calls.size > 0)
        yield* changed(sessionID).pipe(
          Effect.catchCause((cause) => Effect.logWarning("viewers were not told of a stop", { sessionID, cause })),
        )
    })

    const active = (sessionID: SessionID) => list(sessionID).pipe(Effect.map((items) => items.filter(isActive)))

    const running: Interface["running"] = Effect.fn("BackgroundActivity.running")(function* (sessionID, known) {
      const ids = new Set(known.map((call) => call.id))
      const children = new Set(known.flatMap((call) => call.childSessionID ?? []))
      return (yield* active(sessionID))
        .filter((item) => !ids.has(item.id) && !(item.childSessionID && children.has(item.childSessionID)))
        .map(callOf)
    })

    const stop: Interface["stop"] = Effect.fn("BackgroundActivity.stop")(function* (sessionID, calls) {
      if (calls.size === 0) return []
      const wait = yield* ToolBackground.StopWait
      const before = yield* list(sessionID)
      return yield* Effect.forEach(
        calls,
        Effect.fnUntraced(function* ([id, run]): Effect.fn.Return<Stopped> {
          const kept = yield* ShellJobRecord.stopByID(sessionID, id, wait)
          if (kept)
            return { id, tool: ShellID.ToolID, command: ToolBackground.oneLine(kept.command), leftByStop: false, ended: kept.ended }
          const item = before.find((item) => item.id === id)
          if (item && !isActive(item)) return { ...callOf(item), ended: true }
          const now = item?.childSessionID && run !== undefined ? yield* runs.current(item.childSessionID) : undefined
          if (item && now !== undefined && now !== run) return { ...callOf(item), ended: false, continued: true }
          const unanswered: { ended?: boolean } = {}
          // What stops an item may never return.
          const asked = yield* plugin
            .trigger("background.stop", { sessionID, id }, unanswered)
            .pipe(
              // The other items still get their answer, and nothing says that this one ended.
              Effect.catchCause((cause) =>
                Effect.logWarning("a background item could not be stopped", { id, cause }).pipe(Effect.as({ ended: false })),
              ),
              Effect.forkIn(scope, { startImmediately: true }),
            )
          const answer = yield* Fiber.join(asked).pipe(Effect.timeoutOption(wait))
          const answered = Option.isSome(answer) ? answer.value.ended : false
          // One that nobody stopped has ended by itself if it is gone.
          if (item) return { ...callOf(item), ended: answered ?? !(yield* active(sessionID)).some((item) => item.id === id) }
          const call = { id, tool: "", command: "", leftByStop: false }
          return answered === undefined ? { ...call, ended: false, unknown: true } : { ...call, ended: answered }
        }),
        { concurrency: "unbounded" },
      )
    })

    return Service.of({ list, setWake, quiet, running, stop, changed })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [BackgroundJob.node, Plugin.node, EventV2Bridge.node, SessionPrompt.node, SessionRunState.node, Database.node],
})
