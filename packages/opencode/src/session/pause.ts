import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionPauseEvent } from "@opencode-ai/schema/session-pause-event"
import { sql } from "drizzle-orm"
import { Cause, Context, Effect, Layer, Option, Schema, Scope } from "effect"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceState } from "@/effect/instance-state"
import { isRecord } from "@/util/record"
import { Engine } from "@/owner/engine"
import { OwnerQuiescence } from "@/owner/quiescence"
import { MessageID, SessionID } from "./schema"
import { Session } from "./session"
import { SessionStatus } from "./status"
import { LiveEvents } from "./live-events"

/*
 * The durable pause of a session lives in `session.metadata.pause`: no column, so every existing copy of a session
 * row (sync, forks of the row, backups) carries it without a migration. This module only stores and announces it;
 * what a pause does to the loop is SessionPrompt's.
 */

export const Info = SessionPauseEvent.Info
export type Info = SessionPauseEvent.Info & { readonly error?: Refusal }
export const Source = SessionPauseEvent.Source
export type Source = SessionPauseEvent.Source
export const Held = SessionPauseEvent.Held
export type Held = SessionPauseEvent.Held
export const Event = SessionPauseEvent

export const Expected = Schema.Struct({
  expectedPauseAt: Schema.optional(Info.fields.at).annotate({
    description:
      "Only mutate a pause whose at equals this value. A changed or missing pause returns 409 without changes.",
  }),
  expectedPauseSource: Schema.optional(Source).annotate({
    description:
      "Only mutate a pause with exactly these known source fields, independent of object key order. A changed or missing pause returns 409 without changes. Omitted expectations preserve unconditional behavior.",
  }),
})
export type Expected = Schema.Schema.Type<typeof Expected>

export class ChangedError extends Schema.TaggedErrorClass<ChangedError>()("PauseChangedError", {
  sessionID: SessionID,
}) {}

const decode = Schema.decodeUnknownOption(Info)
const decodeRetryMessageID = Schema.decodeUnknownOption(MessageID)
const decodeJson = Schema.decodeUnknownOption(Schema.UnknownFromJsonString)

// Exactly the predicate of `vt_session_paused_idx`, the partial index on session(id) that Vibeterm's collector builds:
// SQLite uses a partial index only for its own expression.
const PAUSED = sql`(CASE WHEN json_valid(${SessionTable.metadata}) THEN json_type(${SessionTable.metadata}, '$.pause') = 'object' ELSE 0 END)`
const PAUSED_INDEX = "vt_session_paused_idx"
const PAUSED_INDEX_DEFINITION = `CREATE INDEX ${PAUSED_INDEX} ON session(id) WHERE (CASE WHEN json_valid(session.metadata) THEN json_type(session.metadata, '$.pause') = 'object' ELSE 0 END)`

type PausedRow = { readonly id: string; readonly pause: string }

/*
 * An unpause that a run has to follow does not end the pause at once: an engine that died before that run began would
 * leave a cut turn or a held prompt to nobody. The pause stays stored with `lifted`, the engine that lifted it, until the
 * run has stored something. While that engine lives the pause is over, for every reader here. Once it is gone, or on
 * another machine, the pause holds as before, with all it held, and can be lifted again. So it does when that engine
 * closed the session before the run had stored anything, which it notes as `left`: it can live on without it. A pause
 * that holds again keeps `lifted`, which says that somebody has asked for its end. Only this module knows of `lifted`:
 * it is in no API, and an engine that never heard of it sees an ordinary pause.
 */
const Lifted = Schema.Struct({ ...Engine.Identity.fields, left: Schema.optional(Schema.Boolean) })
type Lifted = typeof Lifted.Type
const decodeLifted = Schema.decodeUnknownOption(Lifted)

function liftedBy(metadata: Session.Info["metadata"]) {
  return isRecord(metadata?.pause) ? Option.getOrUndefined(decodeLifted(metadata.pause.lifted)) : undefined
}

const mine = (engine: Lifted | undefined) => engine !== undefined && !engine.left && engine.owner === Engine.self().owner

// Engines that are gone although a process has their number. Only `ps` can tell, which must not run while the database is
// locked, so `SessionPause.get` asks outside a transaction and everybody else reads its last answer here.
const gone = new Set<string>()
const nameOf = (engine: Lifted) => `${engine.owner}/${engine.pid}/${engine.startedAt}`

/** Whether the pause is over although it is still stored: the run that follows its unpause has not begun yet. */
export function isLifted(metadata: Session.Info["metadata"]) {
  const engine = liftedBy(metadata)
  return engine !== undefined && !engine.left && (mine(engine) || (!gone.has(nameOf(engine)) && Engine.processElsewhere(engine)))
}

/** The pause that holds the session. */
export function read(metadata: Session.Info["metadata"]): Info | undefined {
  return isLifted(metadata) ? undefined : stored(metadata)
}

function stored(metadata: Session.Info["metadata"]): Info | undefined {
  const value = metadata?.pause
  if (!isRecord(value)) return undefined
  const pause = Option.getOrUndefined(decode(value))
  if (!pause?.error || !isRecord(value.error)) return pause
  const retryMessageID = Option.getOrUndefined(decodeRetryMessageID(value.error.retryMessageID))
  if (!retryMessageID) return pause
  const evidence = Option.getOrUndefined(decodeResubmissionEvidence(value.error.resubmissionEvidence))
  const linkedMessageID = Option.getOrUndefined(decodeRetryMessageID(value.error.linkedMessageID))
  return {
    ...pause,
    error: {
      ...pause.error,
      retryMessageID,
      ...(linkedMessageID && { linkedMessageID }),
      ...(evidence && evidence.retryUserID === retryMessageID && evidence.refusedAssistantID !== retryMessageID && {
        resubmissionEvidence: evidence,
      }),
    },
  }
}

/** Whether `pause` has all that `lifted` had let go, as one does that was set before the run of that unpause had begun. */
export function carries(pause: Info, lifted: Info) {
  return pause.stoppedAt === lifted.stoppedAt && (lifted.held ?? []).every((item, index) => pause.held?.[index]?.at === item.at)
}

/**
 * What became of an unpause whose run has stored nothing: there is nothing left to run (`done`), the run could not begin
 * and the pause holds again (`failed`), or this engine closes the session and the unpause is still owed (`left`).
 */
export type Outcome = "done" | "failed" | "left"

// How often an outcome the database refused is stored again, each time waiting for the writer as long as a request does.
const SETTLE_RETRIES = 8

export function sameSource(a: Source, b: Source) {
  return (["kind", "sessionID", "sessionTitle", "machine", "tool", "client"] as const).every((key) => a[key] === b[key])
}

export function samePause(a: Pick<Info, "at" | "source">, b: Pick<Info, "at" | "source">) {
  return a.at === b.at && sameSource(a.source, b.source)
}

/**
 * Whether a person asked: in the TUI, in Portal, by voice, or with Vibeterm's pause command outside any session. A
 * person's pause outranks one a program set, which the program would lift again once it is done.
 */
export function byPerson(source: Source) {
  if (source.kind === "tui") return true
  // Vibeterm's voice API names the tool; its client is the name of the paired device.
  if (source.kind === "api") return source.client === "portal" || source.tool === "voice"
  return source.tool === "vibeterm_pause_turn" && source.sessionID === undefined && source.client === undefined
}

/**
 * `pause` handed to whoever set `by`: all that the stopped turn needs to go on stays, the refused step of a park and
 * the held prompts included. Only the refused route goes, as a prompt on another one must not lift this pause.
 */
export function handOver(pause: Info, by: Pick<Info, "at" | "source" | "reason" | "root">): Info {
  const { reason: _reason, root: _root, replaced: _replaced, error, ...rest } = pause
  return {
    ...rest,
    at: by.at,
    source: by.source,
    ...(by.reason !== undefined && { reason: by.reason }),
    ...(by.root !== undefined && { root: by.root }),
    ...(error && { error: withoutRoute(error) }),
  }
}

function withoutRoute({ model: _model, ...refusal }: Refusal): Refusal {
  return refusal
}

/** A tool part the model asked for while its session was paused; it was never started. */
export function isDeferred(part: { type: string; state?: { status: string; metadata?: Record<string, any> } }) {
  return part.type === "tool" && part.state?.status === "pending" && !!part.state.metadata?.deferred
}

/*
 * What a tool's execute returns instead of running while its session is paused. The processor turns it into a
 * pending part with `metadata.deferred`; the model never sees it, because every step rebuilds its request from the
 * stored history and a deferred part is settled (unpause or discard) before the next model call.
 */
export function deferredResult(at: number, switched = false) {
  return {
    title: "",
    output: "",
    metadata: { deferred: { reason: "paused" as const, at, ...(switched && { switched: true as const }) } },
  }
}

export function deferredOf(metadata: Record<string, unknown>) {
  const value = metadata.deferred
  if (!isRecord(value) || value.reason !== "paused" || typeof value.at !== "number") return
  return { reason: "paused" as const, at: value.at, ...(value.switched === true && { switched: true as const }) }
}

export const Refusal = SessionPauseEvent.Refusal
const resubmissionEvidence = Schema.Struct({
  kind: Schema.Literals(["first-step-no-effects", "never-dispatched", "source-changed"]),
  refusedAssistantID: MessageID,
  retryUserID: MessageID,
  sourceDigest: Schema.optional(Schema.String),
})
const decodeResubmissionEvidence = Schema.decodeUnknownOption(resubmissionEvidence)
// Engine-only binding to the exact user input after a refused assistant row is dropped.
export type Refusal = SessionPauseEvent.Refusal & {
  readonly retryMessageID?: MessageID
  /** The linked input whose turn the refused step belonged to. */
  readonly linkedMessageID?: MessageID
  readonly resubmissionEvidence?: typeof resubmissionEvidence.Type
}

export const REFUSAL_CODE = "no_routable_account"
export const REFUSAL_PREFIX = "No routable Claude account: "
const isRefusalCode = Schema.is(Refusal.fields.code)

/** Whether opencode parked the session itself for a refusal, of whichever code: that is what its source names as the client. */
export function isPark(pause: Pick<Info, "source">) {
  return pause.source.kind === "api" && isRefusalCode(pause.source.client)
}

/*
 * Pause reasons are read by a person ("paused · /unpause · <reason>"), so each says who paused the session and why.
 * A park keeps Meridian's own message at the end: Vibeterm reads its "No routable Claude account: " prefix and its
 * trailing "(incident inc_...)" token from there.
 */
export function parkReason(message: string, code: Refusal["code"] = REFUSAL_CODE) {
  if (code === "loaner_tier_unavailable") {
    return `opencode paused this session because its Meridian routing tier had no eligible profile; it resumes when that route can run. ${message}`
  }
  return `opencode paused this session because Meridian had no account that could run its step; it resumes once one can. ${message}`
}

/** An automatic switch to another provider stopped the step for `cause`. */
export function switchParkReason(cause: string) {
  return `opencode paused this session because the automatic switch to another provider could not carry its step over: ${cause}. Send a new prompt to try again, or choose another model.`
}

/*
 * Meridian's "no routable account" refusal, found in an error as opencode recorded it, or undefined for any other
 * error. A refusal before the stream is an HTTP 429 whose body keeps every Meridian field; one inside the stream
 * reaches us through the Anthropic SDK with only its message, so the stable message prefix is the fallback match
 * and the incident is read from the message's "(incident inc_...)" token. Only fields of the expected type are
 * copied, because a malformed one would make the whole stored pause undecodable.
 */
export function refusal(error: { name: string; data?: unknown }): Refusal | undefined {
  const data = isRecord(error.data) ? error.data : {}
  const found = [data.responseBody, data.message].flatMap((value) => {
    if (typeof value !== "string") return []
    const body = parseObject(value)
    const inner = body && isRecord(body.error) ? body.error : body
    if (inner && (inner.code === REFUSAL_CODE || startsWithPrefix(inner.message))) return [inner]
    const at = value.indexOf(REFUSAL_PREFIX)
    return at === -1 ? [] : [{ message: value.slice(at) }]
  })[0]
  if (!found) return undefined
  const message = typeof found.message === "string" ? found.message : "No routable account"
  const incident = string(found.incident_id) ?? /\(incident (inc_\d+_\d+)\)\s*$/.exec(message)?.[1]
  return {
    code: REFUSAL_CODE,
    message,
    ...(incident !== undefined && { incident_id: incident }),
    ...(string(found.request_id) !== undefined && { request_id: string(found.request_id) }),
    ...(string(found.reset_at) !== undefined && { reset_at: string(found.reset_at) }),
    ...(Array.isArray(found.profiles) && { profiles: found.profiles.flatMap(profileSummary) }),
    api_error: errorSummary(error, data),
  }
}

/*
 * The pause is read on every change of its session row, so it keeps only what resume and the UI read: the
 * response body, headers and message of the provider error repeat the refusal itself.
 */
function errorSummary(error: { name: string }, data: Record<string, unknown>) {
  return { name: error.name, ...(typeof data.statusCode === "number" && { statusCode: data.statusCode }) }
}

function profileSummary(profile: unknown) {
  if (!isRecord(profile) || typeof profile.id !== "string") return []
  return [
    {
      id: profile.id,
      ...(typeof profile.reason === "string" && { reason: profile.reason }),
      ...((typeof profile.resets_at === "string" || profile.resets_at === null) && { resets_at: profile.resets_at }),
    },
  ]
}

function parseObject(value: string) {
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function startsWithPrefix(value: unknown) {
  return typeof value === "string" && value.startsWith(REFUSAL_PREFIX)
}

function string(value: unknown) {
  return typeof value === "string" ? value : undefined
}

export type Action = "pause" | "unpause" | "discard"

/**
 * The text of the user-only notice a pause, unpause or discard leaves in the transcript, in Vibeterm's metadata
 * block shape so the TUI shows it as provenance.
 */
export function noticeText(input: {
  action: Action
  source: Source
  at: number
  reason?: string
  count?: number
  parked?: boolean
  preserved?: boolean
  /** Subagents an unpause could not release. */
  skipped?: number
}) {
  const call = { pause: "/pause", unpause: "/unpause", discard: "/discard" }[input.action]
  const lines = [
    "[vibeterm_metadata]",
    `call: ${call}`,
    `source: ${input.source.kind}`,
    input.source.client && `client: ${input.source.client}`,
    input.source.tool && `tool: ${input.source.tool}`,
    input.source.sessionID && `from_session: ${input.source.sessionID}`,
    input.source.sessionTitle && `from_session_name: ${input.source.sessionTitle}`,
    input.source.machine && `from_machine: ${input.source.machine}`,
    `sent_at: ${new Date(input.at).toISOString()}`,
    input.reason && `reason: ${input.reason}`,
    "[/vibeterm_metadata]",
  ].filter((line): line is string => !!line)
  const who = describe(input.source)
  const text = {
    pause: input.parked
      ? input.preserved
        ? "Paused: no routable account. The attempt was preserved."
        : "Paused: no routable account. The refused step was dropped; /unpause runs it again."
      : `Paused by ${who}. The running step finishes; nothing else runs until /unpause.`,
    unpause: `Unpaused by ${who}.`,
    discard: `${input.count ?? 0} deferred tool call${input.count === 1 ? "" : "s"} discarded by ${who}.`,
  }[input.action]
  return `${lines.join("\n")}\n\n${text}${input.skipped ? ` ${skippedText(input.skipped)}` : ""}`
}

export function skippedText(count: number) {
  return `${count} subagent${count === 1 ? "" : "s"} could not be released and stay${count === 1 ? "s" : ""} paused: unpause this session once more.`
}

function describe(source: Source) {
  const where = source.machine ? ` on ${source.machine}` : ""
  if (source.kind === "tui") return `the user (TUI)${where}`
  if (source.kind === "tool")
    return `a tool call${source.tool ? ` (${source.tool})` : ""}${source.sessionID ? ` from session ${source.sessionID}` : ""}${where}`
  return `the API${source.client ? ` (${source.client})` : ""}${where}`
}

export interface Interface {
  readonly get: (sessionID: SessionID) => Effect.Effect<Info | undefined>
  /** Stores the pause (or clears it with undefined), then tells status and the bus. */
  readonly write: (sessionID: SessionID, pause: Info | undefined) => Effect.Effect<void>
  /** Ends the pause for a run that has to follow. It stays stored until that run is there (`begun`). */
  readonly lift: (sessionID: SessionID, pause: Info) => Effect.Effect<void>
  /**
   * Stores what became of this engine's unpause of `pause`. If the database refuses, that is tried again for a while, and
   * by the next pause or unpause here before it looks at the session.
   */
  readonly settle: (sessionID: SessionID, pause: Info, outcome: Outcome) => Effect.Effect<void>
  /** A Stop, or a run that reads all there is, has decided since: an outcome still to be stored is `done`. */
  readonly supersede: (sessionID: SessionID) => Effect.Effect<void>
  /**
   * The run that follows this engine's unpause of `pause` has begun. If the session was paused again meanwhile, that
   * pause keeps nothing of this one: what it was handed is the run's now.
   */
  readonly begun: (sessionID: SessionID, pause: Info) => Effect.Effect<void>
  /**
   * Whether what this engine's unpause of `pause` let go is no longer its own: another engine has ended that pause, or one
   * that took it over, and runs the session. Never for a subagent's loop that waited here.
   */
  readonly taken: (sessionID: SessionID, pause: Info) => Effect.Effect<boolean>
  /** Whether the pause holds only because the engine that lifted it is gone: somebody has already asked for its end. */
  readonly owed: (sessionID: SessionID) => Effect.Effect<boolean>
  /** Held prompts were stored again under new IDs. The stored pause names them by those, also a lifted one. */
  readonly follow: (sessionID: SessionID, moved: ReadonlyMap<string, MessageID>) => Effect.Effect<void>
  /** Check ownership and mutate durable state under the same SQLite write lock. */
  readonly mutate: <A, E, R>(
    input: Expected & { readonly sessionID: SessionID },
    f: (current: Info | undefined) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ChangedError, R>
  /** Every paused session of this project, read from the database. */
  readonly list: () => Effect.Effect<Map<SessionID, Info>>
  /**
   * The sessions below this one that hold a pause inherited from it, newest pause first, or only those as old as
   * `pause` or the pause it replaced. One indexed query.
   */
  readonly inherited: (sessionID: SessionID, pause?: Info) => Effect.Effect<SessionID[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionPause") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const status = yield* SessionStatus.Service
    const live = yield* LiveEvents.Service
    const events = yield* EventV2Bridge.Service
    const { db } = yield* Database.Service
    const scope = yield* Scope.Scope

    const get = Effect.fn("SessionPause.get")(function* (sessionID: SessionID) {
      const session = yield* sessions.get(sessionID).pipe(Effect.option)
      if (Option.isNone(session)) return undefined
      const { metadata } = session.value
      const engine = liftedBy(metadata)
      if (engine && !engine.left && Engine.processElsewhere(engine) &&
        Option.isNone(yield* Effect.serviceOption(db.$client.transactionService))) {
        const lives = yield* Engine.livesElsewhere(engine)
        if (lives) gone.delete(nameOf(engine))
        else if (lives === false) gone.add(nameOf(engine))
      }
      return read(metadata)
    })

    const store = Effect.fnUntraced(function* (sessionID: SessionID, pause: Info | undefined, lifted?: Lifted) {
      const current = (yield* sessions.get(sessionID).pipe(Effect.orDie)).metadata ?? {}
      // A cleared pause stays as `null`, never a deleted key: Vibeterm's session sync adds every key the local row
      // lacks from the other machine's copy, so a deleted key came back from a peer still holding the old pause.
      yield* sessions.setMetadata({ sessionID, metadata: { ...current, pause: pause ? { ...pause, ...(lifted && { lifted }) } : null } })
    })

    const announce = Effect.fnUntraced(function* (sessionID: SessionID, pause: Info | undefined) {
      const publicPause = pause?.error?.retryMessageID ? Option.getOrUndefined(decode(pause)) : pause
      yield* DatabaseTransaction.afterCommit(status.setPaused(sessionID, publicPause))
      yield* events.publish(Event.Updated, { sessionID, pause: publicPause ?? null })
    })

    const write = Effect.fn("SessionPause.write")(function* (sessionID: SessionID, pause: Info | undefined) {
      const { metadata } = yield* sessions.get(sessionID).pipe(Effect.orDie)
      const lifted = pause && liftedBy(metadata)
      const before = lifted && stored(metadata)
      const same = before && samePause(before, pause)
      // A new pause that comes before the run of the last unpause has to bring back what that one still owed.
      // A recovery pause decides by itself whether its session's input can still be sent, so it only takes the prompts.
      const owes = before !== undefined && !same && !(yield* get(sessionID))
      const next = !pause || !owes
        ? pause
        : pause.recovery !== undefined
          ? { ...pause, ...((before.held || pause.held) && { held: [...(before.held ?? []), ...(pause.held ?? [])] }) }
          : { ...handOver(before, pause), state: pause.state }
      yield* store(sessionID, next, same ? lifted : undefined)
      yield* announce(sessionID, next)
    })

    const follow = Effect.fn("SessionPause.follow")(function* (sessionID: SessionID, moved: ReadonlyMap<string, MessageID>) {
      const { metadata } = yield* sessions.get(sessionID).pipe(Effect.orDie)
      const pause = stored(metadata)
      if (!pause?.held?.some((item) => moved.has(item.messageID))) return
      const next = { ...pause, held: pause.held.map((item) => ({ ...item, messageID: moved.get(item.messageID) ?? item.messageID })) }
      yield* store(sessionID, next, liftedBy(metadata))
      if (yield* get(sessionID)) yield* announce(sessionID, next)
    })

    const lift = Effect.fn("SessionPause.lift")(function* (sessionID: SessionID, pause: Info) {
      yield* store(sessionID, pause, Engine.self())
      yield* announce(sessionID, undefined)
    })

    const begun = Effect.fn("SessionPause.begun")(function* (sessionID: SessionID, pause: Info) {
      const { metadata } = yield* sessions.get(sessionID).pipe(Effect.orDie)
      // Everybody was told of the end when the pause was lifted, whoever did it.
      if (liftedBy(metadata)) return yield* store(sessionID, undefined)
      const current = stored(metadata)
      if (!current) return
      const { stoppedAt: _stoppedAt, cutTurn: _cutTurn, waiter: _waiter, error: _error, held, ...own } = current
      // It was handed the held prompts first; what came in since follows them.
      const since = held?.slice(pause.held?.length ?? 0)
      const next = { ...own, ...(since?.length && { held: since }) }
      yield* store(sessionID, next)
      yield* announce(sessionID, next)
    })

    const taken = Effect.fn("SessionPause.taken")(function* (sessionID: SessionID, pause: Info) {
      // The other engines leave the turn to the one whose loop waits in it, also when they end the pause.
      if (pause.waiter?.owner === Engine.self().owner) return false
      const { metadata } = yield* sessions.get(sessionID).pipe(Effect.orDie)
      const current = stored(metadata)
      const engine = liftedBy(metadata)
      // One that nobody lifted, or that was lifted here, can be newer than the run another engine has made of this one.
      return !current || (engine !== undefined && !mine(engine)) || !carries(current, pause)
    })

    const owed = Effect.fn("SessionPause.owed")(function* (sessionID: SessionID) {
      const { metadata } = yield* sessions.get(sessionID).pipe(Effect.orDie)
      return liftedBy(metadata) !== undefined && (yield* get(sessionID)) !== undefined
    })

    const unsettled = new Map<SessionID, { readonly pause: Info; outcome: Outcome }>()

    // Inside the write lock: stores an outcome that is still waiting, unless the pause it is about is no longer there.
    const settleWaiting = Effect.fnUntraced(function* (sessionID: SessionID) {
      const entry = unsettled.get(sessionID)
      if (!entry) return
      const session = yield* sessions.get(sessionID).pipe(Effect.option)
      const metadata = Option.isSome(session) ? session.value.metadata : undefined
      const pause = mine(liftedBy(metadata)) ? stored(metadata) : undefined
      // Moved away meanwhile, the session is not this engine's to write, and its new home holds the pause.
      if (pause && samePause(pause, entry.pause) && Option.isSome(yield* sessions.requireExecutionHome(sessionID).pipe(Effect.option))) {
        yield* store(sessionID, entry.outcome === "done" ? undefined : pause, entry.outcome === "left" ? { ...Engine.self(), left: true } : undefined)
        if (entry.outcome !== "done") yield* announce(sessionID, pause)
      }
      yield* DatabaseTransaction.afterCommit(Effect.sync(() => {
        if (unsettled.get(sessionID) === entry) unsettled.delete(sessionID)
      }))
    })

    const settle = Effect.fn("SessionPause.settle")(function* (sessionID: SessionID, pause: Info, outcome: Outcome) {
      const entry = { pause, outcome }
      unsettled.set(sessionID, entry)
      const attempt = live.guard(sessionID, DatabaseTransaction.batch(db, settleWaiting(sessionID))).pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("lifted pause not settled", { "session.id": sessionID, outcome: entry.outcome, cause: Cause.pretty(cause) }).pipe(
            Effect.as(false))),
      )
      if (yield* attempt) return
      const again = Effect.gen(function* () {
        for (let retry = 0; retry < SETTLE_RETRIES; retry++) {
          yield* Effect.sleep(250 * 2 ** retry)
          if (unsettled.get(sessionID) !== entry || (yield* attempt)) return
        }
      }).pipe(Effect.provideService(DatabaseTransaction.Deadline, DatabaseTransaction.standard))
      // Until it is stored, an engine that goes away leaves an unpause that looks owed, so it counts as work.
      yield* OwnerQuiescence.fork(again, scope).pipe(Effect.catchCause((cause) =>
        Effect.logWarning("lifted pause left unsettled", { "session.id": sessionID, outcome, cause: Cause.pretty(cause) })))
    })

    const supersede = (sessionID: SessionID) =>
      Effect.sync(() => {
        const entry = unsettled.get(sessionID)
        if (entry) entry.outcome = "done"
      })

    // The session's publication lease comes before the write lock: taken inside it, by `write`, it would wait for a live
    // view being attached, which waits for this very transaction to read the session.
    const mutate: Interface["mutate"] = (input, f) =>
      // Asked ahead of the lock whether an engine that lifted the pause is gone.
      get(input.sessionID).pipe(Effect.andThen(live.guard(input.sessionID, DatabaseTransaction.boundedBatch(
        db,
        Effect.gen(function* () {
          yield* settleWaiting(input.sessionID)
          const current = yield* get(input.sessionID)
          if (input.expectedPauseAt !== undefined && current?.at !== input.expectedPauseAt)
            return yield* new ChangedError({ sessionID: input.sessionID })
          if (input.expectedPauseSource !== undefined && !(current && sameSource(current.source, input.expectedPauseSource)))
            return yield* new ChangedError({ sessionID: input.sessionID })
          return yield* f(current)
        }),
      )))).pipe(Effect.catchTag("SqlError", Effect.die))

    /*
     * `GET /session/status` lists the paused sessions on every call, and OMO and codelight poll it several times a
     * second; reading every paused row's whole metadata held m4max's event loop for 175 ms at the median. A commit
     * changes `data_version` (made by another connection) or `total_changes()` (by this one), so while neither moved
     * the last answer still holds. No read sees uncommitted rows: this connection's queries outside a transaction
     * wait for an open one to end. The same probe reads the partial index's definition, which Vibeterm may build or
     * drop at any time.
     */
    const listed = new Map<
      string,
      {
        readonly key: string
        readonly metadata: Map<SessionID, Session.Info["metadata"]>
        // Each paused row's decoded pause by its stored text, so a re-read decodes only the pauses that changed.
        readonly decoded: Map<string, { readonly text: string; readonly metadata: Session.Info["metadata"] }>
      }
    >()

    const list = Effect.fn("SessionPause.list")(function* () {
      const ctx = yield* InstanceState.context
      const probe = yield* db
        .get<{ data: number; changes: number; index: string | null }>(
          sql`select (select data_version from pragma_data_version) as data, total_changes() as changes,
            (select sql from sqlite_schema where type = 'index' and name = ${PAUSED_INDEX} collate nocase) as "index"`,
        )
        .pipe(Effect.orDie)
      const indexed = probe?.index?.replace(/\s+/g, " ").trim() === PAUSED_INDEX_DEFINITION
      const key = probe ? `${probe.data}:${probe.changes}:${indexed}` : ""
      const cached = listed.get(ctx.project.id)
      if (key && cached?.key === key) return held(cached.metadata)
      const unindexed = db
        .all<PausedRow>(
          sql`select id, json_extract(${SessionTable.metadata}, '$.pause') as pause from ${SessionTable}
            where project_id = ${ctx.project.id} and ${PAUSED}`,
        )
        .pipe(Effect.orDie)
      const rows = indexed
        ? yield* db
            .all<PausedRow>(
              sql`select id, json_extract(${SessionTable.metadata}, '$.pause') as pause from ${SessionTable}
                indexed by vt_session_paused_idx where ${PAUSED} and project_id = ${ctx.project.id}`,
            )
            .pipe(Effect.catchCause(() => unindexed))
        : yield* unindexed
      const decoded = new Map(
        rows.map((row) => {
          const known = cached?.decoded.get(row.id)
          if (known?.text === row.pause) return [row.id, known] as const
          const value = Option.getOrUndefined(decodeJson(row.pause))
          return [row.id, { text: row.pause, metadata: isRecord(value) ? { pause: value } : undefined }] as const
        }),
      )
      const metadata = new Map([...decoded].map(([id, entry]) => [SessionID.make(id), entry.metadata] as const))
      listed.set(ctx.project.id, { key, metadata, decoded })
      return held(metadata)
    })

    const inherited = Effect.fn("SessionPause.inherited")(function* (sessionID: SessionID, pause?: Info) {
      const rows = yield* db
        .all<{ id: string }>(sql`with recursive tree(id) as (
            select id from ${SessionTable} where parent_id = ${sessionID}
            union select child.id from ${SessionTable} as child join tree on child.parent_id = tree.id
          )
          select tree.id as id from tree join ${SessionTable} as row on row.id = tree.id
          where json_valid(row.metadata) and json_extract(row.metadata, '$.pause.root') = ${sessionID}
            ${pause ? sql`and json_extract(row.metadata, '$.pause.at') in (${pause.at}, ${pause.replaced?.at ?? pause.at})` : sql``}
          order by json_extract(row.metadata, '$.pause.at') desc, tree.id`)
        .pipe(Effect.orDie)
      return rows.map((row) => SessionID.make(row.id))
    })

    return Service.of({ get, write, lift, settle, supersede, begun, taken, owed, follow, mutate, list, inherited })
  }),
)

const held = (rows: Map<SessionID, Session.Info["metadata"]>) =>
  new Map([...rows].flatMap(([id, metadata]) => {
    const pause = read(metadata)
    return pause ? [[id, pause] as const] : []
  }))

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [Session.node, SessionStatus.node, LiveEvents.node, EventV2Bridge.node, Database.node],
})

export * as SessionPause from "./pause"
