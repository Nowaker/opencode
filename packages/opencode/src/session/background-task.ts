import { Effect, Option, Schema } from "effect"
import { and, eq, sql } from "drizzle-orm"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { PartTable } from "@opencode-ai/core/session/sql"
import type { Database } from "@opencode-ai/core/database/database"
import type { Session } from "./session"
import { TurnEnd } from "./turn-end"
import type { MessageID, SessionID } from "./schema"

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

// Whether the parent already holds the result of this child message, from whichever engine delivered it.
export const delivered = (db: Database.Interface["db"], parentID: SessionID, messageID: MessageID) =>
  db
    .select({ id: PartTable.id })
    .from(PartTable)
    .where(
      and(
        eq(PartTable.session_id, parentID),
        sql`json_valid(${PartTable.data}) and json_extract(${PartTable.data}, ${`$.metadata.${RESULT_KEY}.messageID`}) = ${messageID}`,
      ),
    )
    .get()
    .pipe(
      Effect.map((row) => row !== undefined),
      Effect.orDie,
    )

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
  const text = result.parts.findLast((item) => item.type === "text")?.text ?? ""
  if (text.trim()) return { state: "completed", text }
  // A turn that a tool result ended often has no text of its own; that result is its answer.
  const ending = result.parts.find((item) => item.type === "tool" && TurnEnd.ended(item))
  return { state: "completed", text: ending?.type === "tool" && ending.state.status === "completed" ? ending.state.output : text }
}

export * as BackgroundTask from "./background-task"
