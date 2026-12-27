export * as SubagentCompletion from "./subagent-completion.js"

import { Effect, Option } from "effect"
import { and, desc, eq, sql } from "drizzle-orm"
import { BackgroundResult } from "./background-result.js"
import type { Job } from "../job.js"
import type { SessionBackground } from "./background.js"
import type { SessionMessage } from "./message.js"
import type { Database } from "../database/database.js"
import { SubagentGroup } from "./subagent-group.js"
import { SessionHistory } from "./history.js"
import { SessionMessageTable } from "./sql.js"
import { EngineStop } from "../engine-stop.js"
import type { SessionSchema } from "./schema.js"

export const NO_TEXT = "Subagent completed without a text response."

const within = <A, E, R>(effect: Effect.Effect<A, E, R>) => EngineStop.Service.use((claims) => claims.within(effect))
export type RunningBackgroundItem = SessionBackground.OutstandingItem

/** A Session handle narrow enough for both Session.Service and SessionExecution to deliver a report. */
export interface SyntheticSession<E = never> {
  readonly synthetic: (input: {
    readonly id?: SessionMessage.ID
    readonly sessionID: SessionSchema.ID
    readonly text: string
    readonly description?: string
    readonly metadata?: SessionSchema.Metadata
    readonly resume?: boolean
  }) => Effect.Effect<unknown, E>
}

export function text(message: SessionMessage.Info | undefined) {
  if (message?.type !== "assistant") return NO_TEXT
  return texts([message])
}

/** Joins the text of one or more assistant messages in order with a blank line, or NO_TEXT when none has text. */
export function texts(messages: ReadonlyArray<SessionMessage.Info>) {
  return (
    messages
      .flatMap((message) =>
        message.type === "assistant"
          ? message.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .filter((text) => text.length > 0)
          : [],
      )
      .join("\n\n") || NO_TEXT
  )
}

export const read = Effect.fn("SubagentCompletion.read")(function* (
  db: Database.Interface["db"],
  input: Pick<Extract<Job.Recovery, { kind: "subagent" }>, "childSessionID" | "after">,
) {
  const row = yield* db
    .select()
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, input.childSessionID),
        eq(SessionMessageTable.type, "assistant"),
        sql`json_extract(${SessionMessageTable.data}, '$.time.completed') is not null`,
        sql`json_extract(${SessionMessageTable.data}, '$.error') is null`,
        input.after === undefined
          ? undefined
          : sql`${SessionMessageTable.seq} > (
      select ${SessionMessageTable.seq} from ${SessionMessageTable}
      where ${SessionMessageTable.session_id} = ${input.childSessionID} and ${SessionMessageTable.id} = ${input.after}
    )`,
      ),
    )
    .orderBy(desc(SessionMessageTable.seq))
    .limit(1)
    .get()
    .pipe(Effect.orDie)
  return text(row ? yield* SessionHistory.loadMessageRow(db, row).pipe(Effect.orDie) : undefined)
})

/** `value` on one line, with runs of whitespace collapsed. */
export const clean = (value: string) => value.replace(/\s+/g, " ").trim()

/** `value` cut to at most `max` characters, ending with an ellipsis when cut, never splitting a surrogate pair. */
export const truncate = (value: string, max: number) => {
  const chars = Array.from(value)
  return chars.length <= max ? value : `${chars.slice(0, max - 1).join("")}…`
}

const STILL_RUNNING = "\n\nBackground work still running:\n"

export function formatBody(
  body: string,
  childSessionID: SessionSchema.ID,
  background?: ReadonlyArray<RunningBackgroundItem>,
): string {
  if (!background || background.length === 0) return body
  return `${body}${STILL_RUNNING}${background.map((item) => line(item, childSessionID)).join("\n")}`
}

/** One running background item as a list line, naming the session it runs in when that is not `owner`. */
export function line(item: RunningBackgroundItem, owner: SessionSchema.ID) {
  const location = item.sessionID !== owner ? `, in ${item.sessionID}` : ""
  if (item.kind === "codemode") return `- Code Mode script (${item.jobID}${location})`
  if (item.kind === "shell") return `- shell (${item.shellID}${location}): ${clean(item.command)}`
  if (item.kind === "image") return `- image (${item.model}${location}): ${item.path}`
  if (item.kind === "video") return `- video (${item.path}${location})`
  if (item.kind === "subagent-group")
    return `- subagent group ${item.id} (${item.pending}/${item.total} pending${location})`
  return `- subagent (${item.agent}, sessionID: ${item.childSessionID}): ${clean(item.description)}`
}

export const deliver = Effect.fnUntraced(
  function* <E>(
    sessions: SyntheticSession<E>,
    jobs: Pick<Job.Interface, "completeBackground">,
    input: Pick<Job.Info, "status" | "output" | "error" | "notificationID"> & {
      recovery: Extract<Job.Recovery, { kind: "subagent" }>
      resume?: boolean
      db?: Database.Interface["db"]
    },
    options?: { readonly join?: boolean },
  ) {
    if (input.status === "running") return
    const recovery = input.recovery
    if (recovery.group) {
      if (!input.db) return yield* Effect.die(new Error("Subagent group delivery requires a database"))
      yield* SubagentGroup.update(input.db, recovery.group, {
        status: input.status,
        ...(input.output === undefined ? {} : { output: input.output }),
        ...(input.error === undefined ? {} : { error: input.error }),
      })
      const state = yield* SubagentGroup.get(input.db, recovery.parentSessionID, recovery.group.id)
      if (state) yield* admitGroup(sessions, { db: input.db, state, resume: input.resume })
      if (input.notificationID) yield* jobs.completeBackground(input.notificationID)
      return
    }
    if (recovery.notice === "none") {
      if (input.notificationID) yield* jobs.completeBackground(input.notificationID)
      return
    }
    const body =
      input.status === "completed"
        ? (input.output ?? NO_TEXT)
        : input.status === "error"
          ? (input.error ?? "Subagent failed")
          : (input.output ?? input.error ?? "Subagent cancelled")
    // Under subagent_join reports list nothing, ever: no still-running list and no state="running".
    const outstanding = options?.join ? [] : recovery.outstanding
    // Older rows lack the snapshot. Replay their recorded job status and preserve the full report body.
    const state = input.status === "completed" && outstanding?.length ? "running" : input.status
    const formatted = formatBody(body, recovery.childSessionID, outstanding)
    yield* sessions.synthetic({
      ...(input.notificationID ? { id: input.notificationID } : {}),
      sessionID: recovery.parentSessionID,
      ...(input.resume === false ? { resume: false } : {}),
      description: recovery.description,
      text: BackgroundResult.render(
        `kind="subagent" sessionID="${recovery.childSessionID}" state="${state}" description="${recovery.description}"`,
        formatted,
      ),
      metadata: { source: "subagent", childID: recovery.childSessionID, agent: recovery.agent, state: input.status },
    })
    if (input.notificationID) yield* jobs.completeBackground(input.notificationID)
  },
  Effect.uninterruptible,
  (delivery) =>
    Effect.serviceOption(EngineStop.Service).pipe(
      Effect.flatMap((claims) => (Option.isSome(claims) ? claims.value.within(delivery) : delivery)),
    ),
)

const admitGroup = Effect.fnUntraced(function* <E>(
  sessions: SyntheticSession<E>,
  input: { readonly db: Database.Interface["db"]; readonly state: SubagentGroup.State; readonly resume?: boolean },
) {
  const state = input.state
  if (state.delivered || !SubagentGroup.ready(state)) return
  yield* sessions.synthetic({
    id: state.notificationID,
    sessionID: state.parentSessionID,
    ...(input.resume === false ? { resume: false } : {}),
    description: `Subagent group ${state.id}`,
    text: state.slots
      .toSorted((a, b) => a.index - b.index)
      .map(
        (slot) =>
          `<subagent index="${slot.index}"${slot.childSessionID ? ` sessionID="${slot.childSessionID}"` : ""} state="${slot.status}" agent="${slot.agent}" description="${slot.description}">\n${slot.status === "completed" ? (slot.output ?? NO_TEXT) : (slot.error ?? `Subagent ${slot.status}`)}\n</subagent>`,
      )
      .join("\n\n"),
    metadata: { source: "subagent-group", groupID: state.id, total: state.total },
  })
  yield* SubagentGroup.acknowledge(input.db, state)
})

export const deliverGroup = <E>(sessions: SyntheticSession<E>, input: Parameters<typeof admitGroup>[1]) =>
  admitGroup(sessions, input).pipe(Effect.uninterruptible, within)
