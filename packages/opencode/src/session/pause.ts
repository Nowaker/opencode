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

// An unpause that owes a run keeps its pause until the run first writes. A dead or departed lifter leaves it owed.
const Lifted = Schema.Struct({ ...Engine.Identity.fields, left: Schema.optional(Schema.Boolean) })
type Lifted = typeof Lifted.Type
const decodeLifted = Schema.decodeUnknownOption(Lifted)

function liftedBy(metadata: Session.Info["metadata"]) {
  return isRecord(metadata?.pause) ? Option.getOrUndefined(decodeLifted(metadata.pause.lifted)) : undefined
}

const mine = (engine: Lifted | undefined) => engine !== undefined && !engine.left && engine.owner === Engine.self().owner
const gone = new Set<string>()
const nameOf = (engine: Lifted) => JSON.stringify([engine.host, engine.owner, engine.pid, engine.startedAt, engine.boot])

function liveLift(engine: Lifted | undefined) {
  return engine !== undefined && !engine.left && (mine(engine) || (!gone.has(nameOf(engine)) && Engine.processElsewhere(engine)))
}

export function isLifted(metadata: Session.Info["metadata"]) {
  return liveLift(liftedBy(metadata))
}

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

/** A replacement carries the cut turn and the original prefix of held prompts, even after their IDs change. */
export function carries(pause: Info, lifted: Info) {
  return pause.stoppedAt === lifted.stoppedAt && (lifted.held ?? []).every((item, index) => pause.held?.[index]?.at === item.at)
}

export type Outcome = "done" | "failed" | "left"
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
 * Whether a pause is recorded only on the subagents it finds at work. A Meridian restart pauses long sessions whose
 * subagents have nearly all finished: a record on each, and its removal, were hundreds of writes that stopped nothing
 * (mini, 2026-12-29). A subagent that starts to work later finds the pause with `covering`.
 */
export function onlyAtWork(source: Source) {
  return source.kind === "tool" && source.tool === "vibeterm_schedule_meridian_restart"
}

/** Whether such a pause found the session idle and nothing has come up since: neither it nor its end is news. */
export function stoppedNothing(pause: Info) {
  return onlyAtWork(pause.source) && pause.state === "paused" && pause.stoppedAt === undefined &&
    !pause.waiter && !pause.error && !pause.held?.length
}

/**
 * `pause` handed to whoever set `by`: all that the stopped turn needs to go on stays, the refused step of a park and
 * the held prompts included. The refused route goes, as a prompt on another one must not lift this pause, and so does the
 * time at which the engine would have ended it.
 */
export function handOver(pause: Info, by: Pick<Info, "at" | "source" | "reason" | "root" | "until">): Info {
  const { reason: _reason, root: _root, replaced: _replaced, until: _until, resumeAt: _resumeAt, error, ...rest } = pause
  return {
    ...rest,
    at: by.at,
    source: by.source,
    ...(by.reason !== undefined && { reason: by.reason }),
    ...(by.until !== undefined && { until: by.until }),
    ...(by.root !== undefined && { root: by.root }),
    ...(error && { error: withoutRoute(error) }),
  }
}

/**
 * `pause` once a person ended the turn it had stopped, whose prompt was `messageID`: it only holds the session now, and its
 * end has nothing to go on with but held prompts and a refused one that was not part of that turn.
 */
export function withoutTurn(pause: Info, messageID: string): Info {
  const { stoppedAt: _stoppedAt, cutTurn: _cutTurn, waiter: _waiter, error, ...rest } = pause
  if (!error) return rest
  const { retryMessageID, ...refusal } = error
  return { ...rest, error: retryMessageID === messageID ? refusal : error }
}

/**
 * What a Stop leaves of `pause`, the wait for a failed step that it ended: a pause of whoever stopped it, for the prompts
 * that came in meanwhile, as they were accepted. Nothing of the wait stays, so no timer, engine or plugin takes it for one.
 */
export function afterWait(pause: Info, source: Source): Info | undefined {
  if (!pause.held?.length) return undefined
  return { at: Date.now(), mode: "soft", state: "paused", source, reason: STOPPED_WAIT_REASON, held: pause.held }
}

function withoutRoute({ model: _model, ...refusal }: Refusal): Refusal {
  return refusal
}

/** What the model reads of a deferred call after a person stopped the turn. */
export const STOPPED_CALL = "not run: the turn was stopped before this call started"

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
/** The code, and the source's client, of a pause that waits out a failed step for a plugin. */
export const STEP_FAILED_CODE = "step_failed"
export const REFUSAL_PREFIX = "No routable Claude account: "
const isRefusalCode = Schema.is(Refusal.fields.code)

/** Whether opencode parked the session itself for a refusal, of whichever code: that is what its source names as the client. */
export function isPark(pause: Pick<Info, "source">) {
  return pause.source.kind === "api" && isRefusalCode(pause.source.client)
}

/** Whether the session waits to run a failed step again, as a plugin decided. Such a wait ends with a Stop. */
export function waitsOutFailure(pause: Pick<Info, "source"> | undefined) {
  return pause?.source.kind === "api" && pause.source.client === STEP_FAILED_CODE
}

/*
 * Pause reasons are read by a person ("paused · /unpause · <reason>"), so each says who paused the session and why.
 * A park keeps Meridian's own message at the end: Vibeterm reads its "No routable Claude account: " prefix and its
 * trailing "(incident inc_...)" token from there.
 */
export function parkReason(message: string, code: Refusal["code"] = REFUSAL_CODE) {
  // The plugin wrote it for the person.
  if (code === STEP_FAILED_CODE) return message
  if (code === "loaner_tier_unavailable") {
    return `opencode paused this session because its Meridian routing tier had no eligible profile; it resumes when that route can run. ${message}`
  }
  return `opencode paused this session because Meridian had no account that could run its step; it resumes once one can. ${message}`
}

/** No step fits the model any more, and every try at compacting the conversation failed. */
export const COMPACTION_PARK_REASON =
  "opencode paused this session because its conversation no longer fits the model and compacting it failed, also for its older part alone. Unpausing tries again. Switch to another model first if this one keeps failing, or undo the last prompt."

export const STOPPED_WAIT_REASON =
  "A Stop ended the wait for a failed step. Prompts that came in during the wait are held: unpausing answers them."

/** An automatic switch to another provider stopped the step for `cause`. */
export function switchParkReason(reason: string) {
  const cause = reason === "context-budget" ? "the conversation is too large for it" : reason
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
    api_error: errorSummary(error),
  }
}

/*
 * The pause is read on every change of its session row, so it keeps only what resume and the UI read: the
 * response body, headers and message of the provider error repeat the refusal itself.
 */
export function errorSummary(error: { readonly name: string; readonly data?: unknown }) {
  const data = isRecord(error.data) ? error.data : {}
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

function noticeSource(part: { readonly type: string } | undefined) {
  const metadata = part && "metadata" in part ? part.metadata : undefined
  const pause = isRecord(metadata) ? metadata.pause : undefined
  if (isRecord(metadata) && isRecord(pause) && isRecord(pause.source)) return { metadata, pause, source: pause.source }
}

/**
 * A part that came in over the API, which cannot say who lifted a pause: only the engine writes `source.origin`, on
 * notices of its own. An edit of a `stored` notice keeps the origin that one has.
 */
export function withoutClaimedOrigin<T extends { readonly type: string }>(part: T, stored?: { readonly type: string }): T {
  const notice = noticeSource(part)
  if (!notice) return part
  const { origin: _origin, ...source } = notice.source
  const origin = noticeSource(stored)?.source.origin
  const pause = { ...notice.pause, source: { ...source, ...(origin !== undefined && { origin }) } }
  return { ...part, metadata: { ...notice.metadata, pause } }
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
      : `Paused ${who}. The running step finishes; nothing else runs until /unpause.`,
    unpause: `Unpaused ${who}.`,
    discard: `${input.count ?? 0} deferred tool call${input.count === 1 ? "" : "s"} discarded ${who}.`,
  }[input.action]
  return `${lines.join("\n")}\n\n${text}${input.skipped ? ` ${skippedText(input.skipped)}` : ""}`
}

/** The line that says what became of a failed step: `reason` is the plugin's, written for a person. */
export function failureNoticeText(input: { readonly reason: string; readonly pause?: Pick<Info, "at" | "source"> }) {
  return input.pause ? `${input.reason} /unpause tries it now.` : input.reason
}

export function skippedText(count: number) {
  return `${count} subagent${count === 1 ? "" : "s"} could not be released and stay${count === 1 ? "s" : ""} paused: unpause this session once more.`
}

function describe(source: Source) {
  const where = source.machine ? ` on ${source.machine}` : ""
  // An agent can type into a TUI too, so the notice names the place and nobody. Its `origin` comes later, if at all.
  if (source.kind === "tui") return `in the TUI${where}`
  if (source.kind === "tool")
    return `by a tool call${source.tool ? ` (${source.tool})` : ""}${source.sessionID ? ` from session ${source.sessionID}` : ""}${where}`
  return `by the API${source.client ? ` (${source.client})` : ""}${where}`
}

export interface Interface {
  readonly get: (sessionID: SessionID) => Effect.Effect<Info | undefined>
  /** The live lifted pause, which only Stop needs to read as if it were still stored. */
  readonly getLifted: (sessionID: SessionID) => Effect.Effect<Info | undefined>
  /** Stores the pause (or clears it with undefined), then tells status and the bus. */
  readonly write: (sessionID: SessionID, pause: Info | undefined, options?: { readonly replaceLifted: true }) => Effect.Effect<void>
  readonly lift: (sessionID: SessionID, pause: Info) => Effect.Effect<void>
  readonly settle: (sessionID: SessionID, pause: Info, outcome: Outcome) => Effect.Effect<void>
  readonly supersede: (sessionID: SessionID) => Effect.Effect<void>
  readonly begun: (sessionID: SessionID, pause: Info) => Effect.Effect<void>
  readonly taken: (sessionID: SessionID, pause: Info) => Effect.Effect<boolean>
  readonly owed: (sessionID: SessionID) => Effect.Effect<boolean>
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
  /** The pause of the nearest session above this one that holds it without a record of its own. One query up the tree. */
  readonly covering: (sessionID: SessionID) => Effect.Effect<(Info & { readonly root: SessionID }) | undefined>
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

    // A full owner check can spawn ps. Inside the writer use only its last conclusive answer and the PID probe.
    const refresh = Effect.fnUntraced(function* (engine: Lifted | undefined) {
      if (!engine || engine.left || !Engine.processElsewhere(engine) ||
        Option.isSome(yield* Effect.serviceOption(db.$client.transactionService))) return
      const lives = yield* Engine.livesElsewhere(engine)
      if (lives === true) gone.delete(nameOf(engine))
      if (lives === false) gone.add(nameOf(engine))
    })

    const checkedMetadata = Effect.fnUntraced(function* (sessionID: SessionID) {
      const session = yield* sessions.get(sessionID).pipe(Effect.option)
      if (Option.isNone(session)) return
      yield* refresh(liftedBy(session.value.metadata))
      return session.value.metadata
    })

    const get = (sessionID: SessionID) => checkedMetadata(sessionID).pipe(Effect.map(read))
    const getLifted = (sessionID: SessionID) => checkedMetadata(sessionID).pipe(
      Effect.map((metadata) => isLifted(metadata) ? stored(metadata) : undefined),
    )

    const store = Effect.fnUntraced(function* (sessionID: SessionID, pause: Info | undefined, lifted?: Lifted) {
      // A cleared pause stays as `null`, never a deleted key: Vibeterm's session sync adds every key the local row
      // lacks from the other machine's copy, so a deleted key came back from a peer still holding the old pause.
      const metadata = pause && !stoppedNothing(pause) ? undefined : (yield* sessions.get(sessionID).pipe(Effect.orDie)).metadata
      const of = pause ?? stored(metadata)
      // Vibeterm's continuation journal takes a metadata write that leaves the time alone for one by a stranger, and
      // then never applies what waits there. A session with such a claim gets a new time as ever.
      const claimed = isRecord(metadata?.vibeterm) && metadata.vibeterm.continuationAuthority != null
      const value = pause && lifted ? { ...pause, lifted } : pause
      yield* sessions.setPauseMetadata(
        sessionID,
        value ?? null,
        of && stoppedNothing(of) && !claimed ? { touch: false } : undefined,
      )
    })

    const announce = Effect.fnUntraced(function* (sessionID: SessionID, pause: Info | undefined) {
      const publicPause = pause?.error?.retryMessageID ? Option.getOrUndefined(decode(pause)) : pause
      yield* DatabaseTransaction.afterCommit(status.setPaused(sessionID, publicPause))
      yield* events.publish(Event.Updated, { sessionID, pause: publicPause ?? null })
    })

    const write = Effect.fn("SessionPause.write")(function* (sessionID: SessionID, pause: Info | undefined, options?: { readonly replaceLifted: true }) {
      const metadata = pause && !options?.replaceLifted ? (yield* sessions.get(sessionID).pipe(Effect.orDie)).metadata : undefined
      const lifted = liftedBy(metadata)
      const before = lifted && stored(metadata)
      if (!pause || !before) {
        yield* store(sessionID, pause)
        return yield* announce(sessionID, pause)
      }
      if (samePause(before, pause) && pause.recovery === undefined) {
        yield* store(sessionID, pause, lifted)
        return yield* announce(sessionID, liveLift(lifted) ? undefined : pause)
      }
      const held = [...(before.held ?? []), ...(pause.held ?? []).filter((item) => !before.held?.some((old) => old.messageID === item.messageID))]
      // A recovery pause or a new failure wait decides its own retry. It takes no retry evidence from the old pause.
      const next = pause.recovery !== undefined || waitsOutFailure(pause)
        ? { ...pause, ...(held.length && { held }) }
        : { ...handOver(before, pause), ...pause, ...(held.length && { held }) }
      yield* store(sessionID, next)
      yield* announce(sessionID, next)
    })

    const lift = Effect.fn("SessionPause.lift")(function* (sessionID: SessionID, pause: Info) {
      if (pause.recovery !== undefined) return yield* Effect.die(new Error("Recovery pauses cannot be lifted"))
      yield* store(sessionID, pause, Engine.self())
      yield* announce(sessionID, undefined)
    })

    const follow = Effect.fn("SessionPause.follow")(function* (sessionID: SessionID, moved: ReadonlyMap<string, MessageID>) {
      const { metadata } = yield* sessions.get(sessionID).pipe(Effect.orDie)
      const pause = stored(metadata)
      if (!pause?.held?.some((item) => moved.has(item.messageID))) return
      const next = { ...pause, held: pause.held.map((item) => ({ ...item, messageID: moved.get(item.messageID) ?? item.messageID })) }
      yield* store(sessionID, next, liftedBy(metadata))
      if (!isLifted(metadata)) yield* announce(sessionID, next)
    })

    const taken = Effect.fn("SessionPause.taken")(function* (sessionID: SessionID, pause: Info) {
      if (pause.waiter?.owner === Engine.self().owner) return false
      const { metadata } = yield* sessions.get(sessionID).pipe(Effect.orDie)
      const current = stored(metadata)
      const lifted = liftedBy(metadata)
      return !current || (lifted !== undefined && (!mine(lifted) || !samePause(current, pause))) || !carries(current, pause)
    })

    const begun = Effect.fn("SessionPause.begun")(function* (sessionID: SessionID, pause: Info) {
      const { metadata } = yield* sessions.get(sessionID).pipe(Effect.orDie)
      const current = stored(metadata)
      if (!current || !carries(current, pause)) return
      const lifted = liftedBy(metadata)
      if (lifted) {
        if (mine(lifted) && samePause(current, pause)) yield* store(sessionID, undefined)
        return
      }
      const { stoppedAt, cutTurn, waiter, error, held, ...own } = current
      const since = held?.slice(pause.held?.length ?? 0)
      const next = {
        ...own,
        ...((current.recovery !== undefined || waitsOutFailure(current)) && { stoppedAt, cutTurn, waiter, error }),
        ...(since?.length && { held: since }),
      }
      yield* store(sessionID, next)
      yield* announce(sessionID, next)
    })

    const owed = Effect.fn("SessionPause.owed")(function* (sessionID: SessionID) {
      const metadata = yield* checkedMetadata(sessionID)
      return liftedBy(metadata) !== undefined && read(metadata) !== undefined
    })

    const unsettled = new Map<SessionID, { readonly pause: Info; outcome: Outcome }>()

    // Apply the outcome under the same writer lock as pause mutations; a moved or deleted session is no longer ours.
    const settleWaiting = Effect.fnUntraced(function* (sessionID: SessionID) {
      const entry = unsettled.get(sessionID)
      if (!entry) return
      const session = yield* sessions.get(sessionID).pipe(Effect.option)
      const metadata = Option.getOrUndefined(session)?.metadata
      const pause = mine(liftedBy(metadata)) ? stored(metadata) : undefined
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
        Effect.catchCause((cause) => Effect.logWarning("lifted pause not settled", {
          "session.id": sessionID, outcome: entry.outcome, cause: Cause.pretty(cause),
        }).pipe(Effect.as(false))),
      )
      if (yield* attempt) return
      const again = Effect.gen(function* () {
        for (let retry = 0; retry < SETTLE_RETRIES; retry++) {
          yield* Effect.sleep(250 * 2 ** retry)
          if (unsettled.get(sessionID) !== entry || (yield* attempt)) return
        }
      }).pipe(Effect.provideService(DatabaseTransaction.Deadline, Context.get(Context.empty(), DatabaseTransaction.Deadline)))
      yield* OwnerQuiescence.fork(again, scope).pipe(Effect.catchCause((cause) =>
        Effect.logWarning("lifted pause left unsettled", { "session.id": sessionID, outcome, cause: Cause.pretty(cause) })))
    })

    const supersede = (sessionID: SessionID) => Effect.sync(() => {
      const entry = unsettled.get(sessionID)
      if (entry) entry.outcome = "done"
    })

    // The session's publication lease comes before the write lock: taken inside it, by `write`, it would wait for a live
    // view being attached, which waits for this very transaction to read the session.
    const mutate: Interface["mutate"] = (input, f) =>
      checkedMetadata(input.sessionID).pipe(Effect.andThen(live.guard(input.sessionID, DatabaseTransaction.boundedBatch(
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
      ))), Effect.catchTag("SqlError", Effect.die))

    /*
     * `GET /session/status` lists the paused sessions on every call, and OMO and codelight poll it several times a
     * second; reading every paused row's whole metadata held m4max's event loop for 175 ms at the median. A commit
     * changes `data_version` (made by another connection) or `total_changes()` (by this one). An owner can die without
     * either changing, so only ordinary pauses are cached as held. This connection's queries outside a transaction
     * wait for an open one to end. The same probe reads the partial index's definition, which Vibeterm may build or
     * drop at any time.
     */
    const listed = new Map<
      string,
      {
        readonly key: string
        readonly pauses: Map<SessionID, Info>
        readonly lifted: Map<SessionID, { readonly pause: Info; readonly engine: Lifted }>
        // Each paused row's decoded pause by its stored text, so a re-read decodes only the pauses that changed.
        readonly decoded: Map<string, { readonly text: string; readonly pause: Info | undefined; readonly engine: Lifted | undefined }>
      }
    >()

    const listedPauses = Effect.fnUntraced(function* (cached: { readonly pauses: Map<SessionID, Info>; readonly lifted: Map<SessionID, { readonly pause: Info; readonly engine: Lifted }> }) {
      const pauses = new Map(cached.pauses)
      const engines = new Map([...cached.lifted.values()].map(({ engine }) => [nameOf(engine), engine]))
      for (const engine of engines.values()) yield* refresh(engine)
      for (const [id, entry] of cached.lifted) {
        if (!liveLift(entry.engine)) pauses.set(id, entry.pause)
      }
      return pauses
    })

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
      if (key && cached?.key === key) return yield* listedPauses(cached)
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
          const metadata = { pause: value }
          return [row.id, { text: row.pause, pause: stored(metadata), engine: liftedBy(metadata) }] as const
        }),
      )
      const pauses = new Map(
        [...decoded].flatMap(([id, entry]) => (entry.pause && !entry.engine ? [[SessionID.make(id), entry.pause] as const] : [])),
      )
      const lifted = new Map([...decoded].flatMap(([id, entry]) =>
        entry.pause && entry.engine ? [[SessionID.make(id), { pause: entry.pause, engine: entry.engine }] as const] : [],
      ))
      const next = { key, pauses, lifted, decoded }
      listed.set(ctx.project.id, next)
      return yield* listedPauses(next)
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

    const covering = Effect.fn("SessionPause.covering")(function* (sessionID: SessionID) {
      const rows = yield* db
        .all<PausedRow>(sql`with recursive above(id, depth) as (
            select parent_id, 1 from ${SessionTable} where id = ${sessionID}
            union all select row.parent_id, above.depth + 1 from ${SessionTable} as row join above on row.id = above.id
              where above.depth < 100
          )
          select row.id as id, json_extract(row.metadata, '$.pause') as pause
          from above join ${SessionTable} as row on row.id = above.id
          where json_valid(row.metadata) and json_type(row.metadata, '$.pause') = 'object'
          order by above.depth`)
        .pipe(Effect.orDie)
      for (const row of rows) {
        const metadata = { pause: Option.getOrUndefined(decodeJson(row.pause)) }
        const pause = stored(metadata)
        // One that a session above inherited is not looked at: the pause it came from may be gone.
        if (!pause || pause.root || pause.error || !onlyAtWork(pause.source)) continue
        yield* refresh(liftedBy(metadata))
        if (!isLifted(metadata)) return { ...pause, root: SessionID.make(row.id) }
      }
    })

    return Service.of({ get, getLifted, write, lift, settle, supersede, begun, taken, owed, follow, mutate, list, inherited, covering })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [Session.node, SessionStatus.node, LiveEvents.node, EventV2Bridge.node, Database.node],
})

export * as SessionPause from "./pause"
