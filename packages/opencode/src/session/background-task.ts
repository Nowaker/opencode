import { Cause, Effect, Fiber, Option, Schema } from "effect"
import { and, desc, eq, or, sql } from "drizzle-orm"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { EventSequenceTable } from "@opencode-ai/core/event/sql"
import type { Database } from "@opencode-ai/core/database/database"
import { ToolBackground } from "@/tool/background"
import type { SessionPrompt } from "./prompt"
import type { SessionRunState } from "./run-state"
import type { Session } from "./session"
import { MessageID, type SessionID } from "./schema"
import { MessageV2 } from "./message-v2"
import type { SessionStatus } from "./status"

/*
 * A subagent its parent launched in the background, stored in `session.metadata.backgroundTask` of the child. The
 * notification that tells the parent the task finished lives in the launching engine's memory; this record lets an
 * engine that never saw the launch (after the original one was replaced) deliver it.
 */
export const Record = Schema.Struct({
  parentSessionID: Schema.String,
  callID: Schema.optional(Schema.String),
  jobID: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
}).annotate({ identifier: "SessionBackgroundTask" })
export type Record = typeof Record.Type

// The marker on the text part that delivered a child's result to its parent, naming the child message it reports.
export const RESULT_KEY = "backgroundTaskResult"

export function read(metadata: Session.Info["metadata"]): Record | undefined {
  return Option.getOrUndefined(Schema.decodeUnknownOption(Record)(metadata?.backgroundTask))
}

/*
 * The record a parent's tool part describes: the native task tool marks `background`, oh-my-openagent's task tool
 * `run_in_background` and `backgroundTaskId`. Both name the child in `sessionId`.
 */
export function fromToolPart(childID: string, part: SessionV1.Part): Record | undefined {
  if (part.type !== "tool" || part.state.status === "pending") return undefined
  const metadata = part.state.metadata
  if (metadata?.sessionId !== childID) return undefined
  const jobID = [metadata.backgroundTaskId, metadata.jobId].find((value) => typeof value === "string")
  if (metadata.background !== true && !metadata.run_in_background && jobID === undefined) return undefined
  const description = part.state.input?.description
  return {
    parentSessionID: part.sessionID,
    callID: part.callID,
    ...(typeof jobID === "string" && { jobID }),
    ...(typeof description === "string" && { description }),
  }
}

export const write = (sessions: Session.Interface, db: Database.Interface["db"], sessionID: SessionID, record: Record) =>
  DatabaseTransaction.batch(
    db,
    Effect.gen(function* () {
      const current = (yield* sessions.get(sessionID).pipe(Effect.orDie)).metadata ?? {}
      const existing = read(current)
      if (
        existing?.parentSessionID === record.parentSessionID &&
        existing.callID === record.callID &&
        existing.jobID === record.jobID
      )
        return
      yield* sessions.setMetadata({ sessionID, metadata: { ...current, backgroundTask: record } })
    }),
  ).pipe(Effect.catchTag("SqlError", Effect.die))

const ResultMarker = Schema.Struct({ sessionID: Schema.String, messageID: MessageID })

export function resultMessageID(parts: SessionPrompt.PromptInput["parts"]) {
  for (const part of parts) {
    if (part.type !== "text" || !part.synthetic) continue
    const marker = Schema.decodeUnknownOption(ResultMarker)(part.metadata?.[RESULT_KEY])
    if (Option.isSome(marker)) return marker.value.messageID
  }
}

export const delivered = (db: Database.Interface["db"], parentID: SessionID, messageID: MessageID) =>
  db
    .select({ id: PartTable.message_id })
    .from(PartTable)
    .where(
      and(
        eq(PartTable.session_id, parentID),
        sql`json_valid(${PartTable.data}) and json_extract(${PartTable.data}, ${`$.metadata.${RESULT_KEY}.messageID`}) = ${messageID}`,
      ),
    )
    .get()
    .pipe(
      Effect.map((row) => row?.id),
      Effect.orDie,
    )

export const recoveryStamp = (db: Database.Interface["db"], sessionID: SessionID) => db
  .select({ id: SessionTable.id, parent: SessionTable.parent_id, seq: EventSequenceTable.seq })
  .from(SessionTable)
  .leftJoin(EventSequenceTable, eq(EventSequenceTable.aggregate_id, SessionTable.id))
  .where(and(
    or(eq(SessionTable.id, sessionID), eq(SessionTable.parent_id, sessionID)),
    sql`case when json_valid(${SessionTable.metadata}) then
          json_extract(${SessionTable.metadata}, '$.backgroundTask.jobID') = ${SessionTable.id}
          and json_extract(${SessionTable.metadata}, '$.backgroundTask.parentSessionID') = ${SessionTable.parent_id}
        end`,
  ))
  .orderBy(SessionTable.id)
  .all()
  .pipe(Effect.map((rows) => JSON.stringify(rows)), Effect.orDie)

interface Services {
  readonly sessions: Session.Interface
  readonly status: SessionStatus.Interface
  readonly runs: Pick<SessionRunState.Interface, "current">
  readonly db: Database.Interface["db"]
}

// The newest call decides: a child launched in the background can be continued by a call that waits for it.
const backgroundCall = (db: Database.Interface["db"], parentID: SessionID, childID: SessionID) =>
  db
    .select()
    .from(PartTable)
    .where(
      and(
        eq(PartTable.session_id, parentID),
        sql`json_valid(${PartTable.data}) and json_extract(${PartTable.data}, '$.state.metadata.sessionId') = ${childID}`,
      ),
    )
    .orderBy(desc(PartTable.time_created), desc(PartTable.id))
    .get()
    .pipe(
      Effect.map((row) => {
        if (!row) return undefined
        const part = { ...row.data, id: row.id, sessionID: row.session_id, messageID: row.message_id } as SessionV1.Part
        // A plugin can give a call that waits for its subagent a task ID as well. Handing it over ends that call.
        if (part.type === "tool" && part.state.status === "running") {
          const metadata = part.state.metadata
          if (metadata?.background !== true && !metadata?.run_in_background) return null
        }
        return fromToolPart(childID, part) ?? null
      }),
      Effect.orDie,
    )

export const finishedNative = Effect.fn("BackgroundTask.finishedNative")(function* (
  services: Pick<Services, "db" | "sessions">,
  child: Session.Info,
  since: number,
) {
  const record = read(child.metadata)
  const parentID = child.parentID
  if (!parentID || record?.parentSessionID !== parentID || record.jobID !== child.id) return
  const result = Option.getOrUndefined(yield* services.sessions.findMessage(child.id, ({ info }) =>
    info.role === "assistant" && !info.summary).pipe(Effect.orDie))
  if (!result || result.info.role !== "assistant" || result.info.time.completed === undefined ||
      result.info.time.completed < since || result.info.ended === "cancel" ||
      SessionV1.AbortedError.isInstance(result.info.error) || (!result.info.error && MessageV2.hasOutstandingTurn(result))) return
  // A foreground continuation can supersede the durable launch. No tool part at all is normal after a move or compaction.
  const call = yield* backgroundCall(services.db, parentID, child.id)
  if (call === null || (call?.jobID !== undefined && call.jobID !== child.id)) return
  if (yield* delivered(services.db, parentID, result.info.id)) return
  return { parentID, description: record.description ?? child.id, messageID: result.info.id, ...outcome(result) }
})

interface Running extends ToolBackground.Running {
  readonly childSessionID: SessionID
}

/**
 * The subagents that work for the session in the background, oldest first, each under the ID its launch gave the model. A
 * stop of the session ends the engine's own; those a plugin launched go on.
 *
 * A call's result names one session. Of several subagents a plugin started with one call only that one is found, and none
 * that took over in a new session after its call had returned. The plugin lists those (`background.list`).
 */
export const running = Effect.fn("BackgroundTask.running")(function* (services: Services, parentID: SessionID) {
  const statuses = yield* services.status.list()
  const working = (yield* services.sessions.children(parentID)).filter(
    (child) => (statuses.get(child.id)?.type ?? "idle") !== "idle",
  )
  const tasks = yield* Effect.forEach(
    working.toSorted((a, b) => a.time.created - b.time.created),
    Effect.fnUntraced(function* (child) {
      const launch = yield* backgroundCall(services.db, parentID, child.id)
      if (!launch) return []
      const run = yield* services.runs.current(child.id)
      const task: Running = {
        id: launch.jobID ?? child.id,
        tool: "task",
        command: child.title,
        leftByStop: false,
        childSessionID: child.id,
        ...(run && { run }),
      }
      return [task]
    }),
  )
  return tasks.flat()
})

/**
 * Stops those of the session's background subagents that `only` names, with the ones they launched themselves. A
 * continued subagent keeps its ID, so a name can come with the run somebody was shown: a later one then goes on.
 */
export const stop = Effect.fn("BackgroundTask.stop")(function* (
  services: Services & Pick<SessionPrompt.Interface, "cancel" | "cancelRun">,
  parentID: SessionID,
  only: ReadonlyMap<string, string | undefined>,
) {
  const wait = yield* ToolBackground.StopWait
  // Read before the stop: a subagent that ends first would hide what it launched.
  const under = (sessionID: SessionID): Effect.Effect<SessionID[]> =>
    running(services, sessionID).pipe(
      Effect.flatMap((tasks) => Effect.forEach(tasks, (task) => under(task.childSessionID))),
      Effect.map((nested) => [sessionID, ...nested.flat()]),
    )
  const named = (yield* running(services, parentID)).filter((task) => only.has(task.id))
  return yield* Effect.forEach(
    named,
    Effect.fnUntraced(function* (task) {
      const how = { requester: "api", endsTurn: true } as const
      const run = only.get(task.id)
      const launched = (yield* under(task.childSessionID)).slice(1)
      const stopping = yield* Effect.gen(function* () {
        if (run === undefined) yield* services.cancel(task.childSessionID, how)
        else if (!(yield* services.cancelRun(task.childSessionID, run, how))) return false
        yield* Effect.forEach(launched, (sessionID) => services.cancel(sessionID, how), { discard: true })
        return true
      }).pipe(Effect.forkDetach({ startImmediately: true }))
      const stopped = yield* Fiber.join(stopping).pipe(Effect.timeoutOption(wait))
      const ended = (yield* services.status.get(task.childSessionID)).type === "idle"
      // Another stop can have ended the named run, which then has no name while it closes.
      const now = yield* services.runs.current(task.childSessionID)
      const continued = Option.isSome(stopped) && !stopped.value && now !== undefined && now !== run
      return { ...task, ended, ...(!ended && continued && { continued }) }
    }),
    { concurrency: "unbounded" },
  )
})

export function renderOutput(input: {
  sessionID: SessionID
  state: "running" | "completed" | "error"
  summary?: string
  text: string
}) {
  const tag = input.state === "error" ? "task_error" : "task_result"
  return [
    `<task id="${input.sessionID}" state="${input.state}">`,
    ...(input.summary ? [`<summary>${input.summary}</summary>`] : []),
    `<${tag}>`,
    input.text,
    `</${tag}>`,
    "</task>",
  ].join("\n")
}

export const sendResult = (
  prompt: SessionPrompt.Interface["prompt"],
  input: {
    readonly parentID: SessionID
    readonly sessionID: SessionID
    readonly description: string
    readonly messageID?: MessageID
    readonly state: "completed" | "error"
    readonly text: string
    readonly agent?: string
    readonly variant?: string
    readonly queued?: boolean
  },
) => prompt({
  sessionID: input.parentID,
  ...(input.queued && { noReply: true }),
  ...(input.agent && { agent: input.agent }),
  ...(input.variant !== undefined && { variant: input.variant }),
  parts: [{
    type: "text",
    synthetic: true,
    ...(input.messageID && { metadata: { [RESULT_KEY]: { sessionID: input.sessionID, messageID: input.messageID } } }),
    text: renderOutput({
      sessionID: input.sessionID,
      state: input.state,
      summary: `Background task ${input.state === "completed" ? "completed" : "failed"}: ${input.description}`,
      text: input.text,
    }),
  }],
}).pipe(
  Effect.as(true),
  Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.succeed(false) :
    Effect.logWarning("background task result not delivered", {
      "session.id": input.parentID, childSessionID: input.sessionID, messageID: input.messageID, cause: Cause.pretty(cause),
    }).pipe(Effect.as(false))),
)

// What a finished child turn reports to its parent, as the native task tool reads it.
export function outcome(result: SessionV1.WithParts): { state: "completed" | "error"; text: string } {
  if (result.info.role === "assistant" && result.info.error) {
    const error = result.info.error
    return {
      state: "error",
      text: "message" in error.data && typeof error.data.message === "string" ? error.data.message : error.name,
    }
  }
  // Canceled between two steps, it has no error, and its last text is only as far as it got.
  if (result.info.role === "assistant" && result.info.ended === "cancel")
    return { state: "error", text: "Canceled before it was finished" }
  // A plugin can keep a compacted turn from going on. The summary is then the last message, but not an answer.
  if (result.info.role === "assistant" && result.info.summary)
    return { state: "error", text: "Stopped after its conversation was compacted, before it was finished" }
  const failed = result.parts.findLast((item) => item.type === "tool" && item.state.status === "error")
  if (failed?.type === "tool" && failed.state.status === "error") return { state: "error", text: failed.state.error }
  // A pause or an API abort between two steps leaves no mark on the step, but its turn was not over.
  if (
    result.info.role === "assistant" && result.info.structured === undefined &&
    ["tool-calls", "unknown"].includes(result.info.finish ?? "")
  )
    return { state: "error", text: "Stopped before it was finished" }
  return { state: "completed", text: result.parts.findLast((item) => item.type === "text")?.text ?? "" }
}

export * as BackgroundTask from "./background-task"
