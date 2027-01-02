import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Busy } from "@/busy"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { OwnerQuiescence } from "@/owner/quiescence"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Session } from "./session"
import { SessionID, MessageID, PartID } from "./schema"
import { Provider } from "@/provider/provider"
import { MessageV2 } from "./message-v2"
import { MessageHistoryState } from "./message-history-state"
import type { MachineProvenance } from "./machine-provenance"
import { Token } from "@/util/token"
import { SessionProcessor } from "./processor"
import { SessionRunState } from "./run-state"
import { Agent } from "@/agent/agent"
import { Plugin } from "@/plugin"
import type { Hooks } from "@opencode-ai/plugin"
import { Config } from "@/config/config"
import { NotFoundError } from "@/storage/storage"
import { NamedError } from "@opencode-ai/core/util/error"

import { Cause, Deferred, Effect, Exit, Fiber, Layer, Context, Option, Schema, Scope } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { EffectBridge } from "@/effect/bridge"
import { isOverflow as overflow, usable } from "./overflow"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { buildPrompt } from "@opencode-ai/core/session/compaction"
import { SessionCompactionEvent } from "@opencode-ai/schema/session-compaction-event"
import {
  canceledPart, closedPart, isPersonsInput, isQueuedInput, openPart, openParts, settleContinuation, unreadContinuations,
} from "./compaction-continuation"
import { compareMessageTime, isMachineInput, queueRule, type Profile } from "./prompt-profile"
import { LiveEvents } from "./live-events"
import { SessionPause } from "./pause"
import { Engine } from "@/owner/engine"
import { SessionAbort } from "./abort"
import { SessionRetry } from "./retry"
import { SummaryRequest } from "./summary-request"

export const Event = SessionCompactionEvent

export const PRUNE_MINIMUM = 20_000
export const PRUNE_PROTECT = 40_000
const PRUNE_PROTECTED_TOOLS = ["skill"]
const MIN_PRESERVE_RECENT_TOKENS = 2_000
const MAX_PRESERVE_RECENT_TOKENS = 15_000
type Turn = {
  start: number
  end: number
  id: MessageID
}

type Tail = {
  start: number
  id: MessageID
}

type CompletedCompaction = {
  userIndex: number
  assistantIndex: number
}

/** An instant in this machine's own time, in the form Vibeterm's metadata gives every datetime beside its UTC one. */
function localInstant(at: number) {
  const offset = -new Date(at).getTimezoneOffset()
  const pad = (value: number) => String(value).padStart(2, "0")
  const zone = `${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  const local = new Date(at + offset * 60_000).toISOString().slice(0, -1)
  return `${local}${zone} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`
}

function cutNote(input: { at: number; held: SessionV1.WithParts[]; failed: number }) {
  return [
    "[vibeterm_metadata]",
    "call: compaction_cut",
    `compacted_at: ${new Date(input.at).toISOString()}`,
    `compacted_at_local: ${localInstant(input.at)}`,
    `held_back_messages: ${input.held.length}`,
    `first_held_back: ${input.held[0].info.id}`,
    `last_held_back: ${input.held.at(-1)!.info.id}`,
    ...(input.failed ? [`failed_compactions_left_out: ${input.failed}`] : []),
    "[/vibeterm_metadata]",
    "",
    "---",
    "",
    "This conversation was compacted at a chosen message. The summary above covers everything before it. " +
      (input.held.length === 1
        ? "The message there was held back from the summary and follows below, unchanged. "
        : `The ${input.held.length} messages from there on were held back from the summary and follow below, unchanged. `) +
      "Treat what follows as the live conversation and carry on from the end of it.",
  ].join("\n")
}

function summaryText(message: SessionV1.WithParts) {
  const text = message.parts
    .filter((part): part is SessionV1.TextPart => part.type === "text")
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim()
  return text || undefined
}

/** Whether media make up most of what was sent, going by the length of their data. One behind a link has no known size. */
function mostlyMedia(messages: SessionV1.WithParts[]) {
  const media = messages.flatMap((msg) => msg.parts).flatMap((part) => part.type === "file" ? [part]
    : part.type === "tool" && part.state.status === "completed" ? part.state.attachments ?? [] : [])
    .filter((file) => MessageV2.isMedia(file.mime))
  if (media.length === 0) return false
  if (media.some((file) => !file.url.startsWith("data:"))) return true
  const size = media.reduce((sum, file) => sum + file.url.length, 0)
  return size > JSON.stringify(messages.map((msg) => msg.parts)).length - size
}

function completedCompactions(messages: SessionV1.WithParts[]) {
  const users = new Map<MessageID, number>()
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (msg.info.role !== "user") continue
    if (!msg.parts.some((part) => part.type === "compaction")) continue
    users.set(msg.info.id, i)
  }

  return messages.flatMap((msg, assistantIndex): CompletedCompaction[] => {
    if (msg.info.role !== "assistant") return []
    if (!msg.info.summary || !msg.info.finish || msg.info.error) return []
    const userIndex = users.get(msg.info.parentID)
    if (userIndex === undefined) return []
    return [{ userIndex, assistantIndex }]
  })
}

/*
 * A /compact sent while a turn is running lands between two steps of that turn, and prompts the user typed
 * meanwhile sit around it - before the compaction message when they were sent first, after it otherwise.
 * Neither is history: each is the next thing the user wants answered. They are the user messages newer than the
 * input the newest step answered, which carry something the user wrote (a synthetic-only message is a plugin's
 * note, which no turn was ever meant to answer). One can be older than that step: it waited through it for a
 * turn of its own.
 */
function queuedPrompts(messages: SessionV1.WithParts[], parentID: MessageID) {
  const step = MessageV2.latest(MessageV2.withoutFailedCompactions(messages)).assistant
  const answered = step && (messages.find((msg) => msg.info.id === step.parentID)?.info ?? step)
  return messages.filter(
    (msg) => isQueuedInput(msg) && msg.info.id !== parentID && (!answered || compareMessageTime(msg.info, answered) > 0),
  )
}

function hookModel(model: Provider.Model) {
  return {
    providerID: model.providerID,
    modelID: model.id,
    limit: { context: model.limit.context, input: model.limit.input, output: model.limit.output },
  }
}

function indexTransformed(messages: SessionV1.WithParts[]) {
  const index = new Map<MessageID, SessionV1.WithParts | undefined>()
  for (const msg of messages) index.set(msg.info.id, index.has(msg.info.id) ? undefined : msg)
  return index
}

function projectHistoricalPrompt(source: SessionV1.WithParts, msg: SessionV1.WithParts | undefined) {
  const { id, sessionID } = source.info
  const original = new Set(source.parts.flatMap((part) =>
    part.type === "text" && part.sessionID === sessionID && part.messageID === id ? [part.id] : [],
  ))
  const parts = msg?.info.sessionID === sessionID && msg.info.role === "user"
    ? msg.parts.flatMap((part) => {
        if (part.type !== "text" || typeof part.text !== "string" || part.sessionID !== sessionID || part.messageID !== id ||
          !original.delete(part.id)) return []
        return [{ id: part.id, type: part.type, text: part.text, synthetic: part.synthetic, ignored: part.ignored }]
      })
    : []
  return { id, parts }
}

function preserveRecentBudget(input: { cfg: ConfigV1.Info; model: Provider.Model }) {
  return (
    input.cfg.compaction?.preserve_recent_tokens ??
    Math.min(MAX_PRESERVE_RECENT_TOKENS, Math.max(MIN_PRESERVE_RECENT_TOKENS, Math.floor(usable(input) * 0.25)))
  )
}

function turns(messages: SessionV1.WithParts[]) {
  const result: Turn[] = []
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (msg.info.role !== "user") continue
    if (msg.parts.some((part) => part.type === "compaction")) continue
    result.push({
      start: i,
      end: messages.length,
      id: msg.info.id,
    })
  }
  for (let i = 0; i < result.length - 1; i++) {
    result[i].end = result[i + 1].start
  }
  return result
}

function splitTurn(input: {
  messages: SessionV1.WithParts[]
  turn: Turn
  model: Provider.Model
  budget: number
  estimate: (input: { messages: SessionV1.WithParts[]; model: Provider.Model }) => Effect.Effect<number>
}) {
  return Effect.gen(function* () {
    if (input.budget <= 0) return undefined
    if (input.turn.end - input.turn.start <= 1) return undefined
    for (let start = input.turn.start + 1; start < input.turn.end; start++) {
      const size = yield* input.estimate({
        messages: input.messages.slice(start, input.turn.end),
        model: input.model,
      })
      if (size > input.budget) continue
      return {
        start,
        id: input.messages[start]!.info.id,
      } satisfies Tail
    }
    return undefined
  })
}

/** The chosen message is not in the active context, nothing precedes the cut there, or a pending revert hides it. */
export class CutUnavailable extends Schema.TaggedErrorClass<CutUnavailable>()("CompactionCutUnavailable", {
  message: Schema.String,
}) {}

/** Stored on a summary that nobody waited for any more. */
export const PUT_OFF = "Compaction was put off because you sent a message. It is tried again once the conversation has grown."

/**
 * How much of a conversation the last tries at its summary cover, once it failed as a whole: its older half, then its
 * oldest quarter, by the bytes the summarizer would read. What is newer stays word for word, and the next compaction
 * summarizes it.
 */
const OLDER_SHARES = [1 / 2, 1 / 4]

/** Now, or when it began if the history is ahead of the clock. */
const endOf = ({ time }: SessionV1.Assistant) => Math.max(Date.now(), time.created)

/** What ends the tries at a compaction before one works: a person who writes while the turn can go on, or a pause. */
type Halt = "put-off" | "paused"

type Try = {
  readonly halted: Deferred.Deferred<Halt>
  /** Done by a pause alone, which also ends what a person's prompt does not. */
  readonly paused: Deferred.Deferred<void>
  /** The messages whose changes are not somebody writing. */
  readonly known: Set<MessageID>
  /** The try before this one. All write the same summary message, so what failed leaves nothing in the conversation. */
  readonly after?: Failure
  /** Summarize only what is older than this message. */
  readonly cut?: MessageID
}

/** What a compaction that is not over yet has stored. */
type Unfinished = {
  readonly message: SessionV1.Assistant
  /** The mark that keeps its request open. */
  readonly open: SessionV1.TextPart
}

type Failure = Unfinished & {
  readonly kind: "failed"
  /** What the provider said, word for word. */
  readonly error: string
  /** The network, the provider or an account failed, not this compaction: other tries would end the same way now. */
  readonly fault: boolean
  /** Whether the same try can end differently. */
  readonly repeatable: boolean
  /** How large a request the next try may send. */
  readonly limit: number
  /** The messages it was to summarize, if a cut among them can be stored. */
  readonly head: readonly SessionV1.WithParts[]
}

type ProcessInput = {
  readonly messages: SessionV1.WithParts[]
  readonly sessionID: SessionID
  /** The loop was already running a turn: prompts queued behind it are answered after the summary. */
  readonly deferQueued?: boolean
  /** What that turn ran on. */
  readonly turn?: Profile
  /** The prompt that turn was answering. What it asked for beyond its text goes with the continuation. */
  readonly asked?: SessionV1.User
  /** The turn cannot go on without the summary, so a person's prompt does not stop the attempts at one. */
  readonly needed?: boolean
  /** A person ended the turn before this compaction: nothing goes on after the summary but what is queued. */
  readonly ended?: boolean
  /** A person ended the turn, but input that cannot move behind the summary still wants an answer. */
  readonly answersOnly?: boolean
  readonly profileDeferred?: ReadonlySet<MessageID>
  /** Earlier compactions left out of `messages` because they failed; the note of a chosen cut counts them. */
  readonly settled?: readonly SessionV1.WithParts[]
  readonly claimQueued?: (messages: SessionV1.WithParts[], commit: boolean) => SessionV1.WithParts[]
  readonly onContinuation?: (part: SessionV1.TextPart) => void
  readonly onMoved?: (moves: ReadonlyMap<string, MessageID>) => void
  readonly onReplayed?: (from: MessageID, to: MessageID) => void
  readonly onFinished?: (mark: SessionV1.TextPart | undefined) => void
  /** There is work to go on with: continue it after the summary even though the compaction was manual. */
  readonly resume?: boolean
  /** Whose canceled work is still owed: its continuation waits for a person's next prompt instead of resuming now. */
  readonly owes?: SessionV1.User
  /** The session's chosen profile now. An automatic compaction runs and continues on it, not on its request's stamp. */
  readonly route?: Pick<SessionV1.User, "agent" | "model">
  /** It compacts a linked turn, whose continuation goes on on `route`, taken over by no prompt waiting behind it. */
  readonly linked?: boolean
} & (
  | { readonly part: SessionV1.CompactionPart }
  | { readonly part?: never; readonly parentID: MessageID; readonly auto: boolean; readonly overflow?: boolean }
)

type CutInput = {
  readonly sessionID: SessionID
  readonly messageID: MessageID
  readonly side: "before" | "after"
}

export interface Interface {
  readonly isOverflow: (input: {
    tokens: SessionV1.Assistant["tokens"]
    model: Provider.Model
  }) => Effect.Effect<boolean>
  /**
   * Whether a summary of these messages needs a larger request than the model that writes it takes. The tokens a step
   * counts do not show that: Meridian leaves old messages out of a step, and another model counts them differently.
   * `sizes` keeps what was measured before; pass the same map for every step of a run.
   */
  readonly outgrown: (input: {
    messages: readonly SessionV1.WithParts[]
    model: Provider.Model
    sizes: SummaryRequest.Sizes
  }) => Effect.Effect<{ readonly bytes: number; readonly limit: number; readonly due: boolean }>
  readonly prune: (input: { sessionID: SessionID }) => Effect.Effect<void>
  /**
   * One that fails is tried again at once, then for the older half of the conversation, then for the oldest quarter.
   * `failed`: none of that worked. `stop`: it was put off for a person's prompt, or the provider or an account failed,
   * which uses up no tries. `paused`: a pause ended the tries, and the request waits as if it had not been started.
   * `superseded`: another engine compacted for the same request meanwhile and was first, so that one goes on.
   */
  readonly process: (
    input: ProcessInput,
  ) => Effect.Effect<"continue" | "stop" | "failed" | "paused" | "superseded", MachineProvenance.ExecutionError>
  readonly create: (input: {
    sessionID: SessionID
    agent: string
    model: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
    auto: boolean
    overflow?: boolean
    continuationMessageID?: MessageID
    /** The request's time, from a run that knows its history. */
    created?: number
  }) => Effect.Effect<MessageID, MachineProvenance.ExecutionError | MessageHistoryState.Error>
  /**
   * Requests a compaction cut at a chosen message: everything older is summarized, everything from the cut on stays
   * as it is. `after` cuts right behind the message; behind the newest one nothing is left to hold back, which is an
   * ordinary compaction.
   */
  readonly cut: (
    input: CutInput & { agent: string; model: { providerID: ProviderV2.ID; modelID: ModelV2.ID } },
  ) => Effect.Effect<MessageID, Session.BusyError | CutUnavailable | MachineProvenance.ExecutionError | MessageHistoryState.Error>
  /**
   * Fails exactly when `cut` would, storing nothing. A pending revert counts as applied, so a caller checks before it
   * applies one: a refused cut then leaves the reverted messages restorable.
   */
  readonly checkCut: (input: CutInput) => Effect.Effect<void, Session.BusyError | CutUnavailable>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionCompaction") {}

export const use = serviceUse(Service)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const session = yield* Session.Service
    const agents = yield* Agent.Service
    const plugin = yield* Plugin.Service
    const processors = yield* SessionProcessor.Service
    const provider = yield* Provider.Service
    const events = yield* EventV2Bridge.Service
    const flags = yield* RuntimeFlags.Service
    const database = yield* Database.Service
    const state = yield* SessionRunState.Service
    const live = yield* LiveEvents.Service
    const pauses = yield* SessionPause.Service
    const scope = yield* Scope.Scope

    const isOverflow = Effect.fn("SessionCompaction.isOverflow")(function* (input: {
      tokens: SessionV1.Assistant["tokens"]
      model: Provider.Model
    }) {
      return overflow({
        cfg: yield* config.get(),
        tokens: input.tokens,
        model: input.model,
        outputTokenMax: flags.outputTokenMax,
      })
    })

    /** The bytes a request for a summary may take. A model without a known limit gets it whole. */
    const requestLimit = (cfg: ConfigV1.Info, model: Provider.Model) =>
      Math.floor(usable({ cfg, model, outputTokenMax: flags.outputTokenMax }) * SummaryRequest.density(model)) || Infinity

    const outgrown: Interface["outgrown"] = Effect.fn("SessionCompaction.outgrown")(function* (input) {
      const cfg = yield* config.get()
      const chosen = (yield* agents.get("compaction")).model
      const model = chosen
        ? yield* provider.getModel(chosen.providerID, chosen.modelID).pipe(Effect.catch(() => Effect.succeed(input.model)))
        : input.model
      const limit = requestLimit(cfg, model)
      const size = SummaryRequest.measure(MessageV2.withoutFailedCompactions([...input.messages]), input.sizes)
      return {
        bytes: size.total,
        limit,
        // A large summary and what is kept behind it are not a reason to compact again: something has to have come since.
        due: cfg.compaction?.auto !== false && size.total > limit && size.grown > limit * SummaryRequest.GROWTH,
      }
    })

    const estimate = Effect.fn("SessionCompaction.estimate")(function* (input: {
      messages: SessionV1.WithParts[]
      model: Provider.Model
    }) {
      const msgs = yield* MessageV2.toModelMessagesEffect(input.messages, input.model)
      return Token.estimate(JSON.stringify(msgs))
    })

    const select = Effect.fn("SessionCompaction.select")(function* (input: {
      messages: SessionV1.WithParts[]
      cfg: ConfigV1.Info
      model: Provider.Model
    }) {
      const limit = input.cfg.compaction?.tail_turns
      if (limit !== undefined && limit <= 0) return { head: input.messages, tail_start_id: undefined }
      const budget = preserveRecentBudget({ cfg: input.cfg, model: input.model })
      const all = turns(input.messages)
      if (!all.length) return { head: input.messages, tail_start_id: undefined }
      const recent = limit === undefined ? all : all.slice(-limit)

      let total = 0
      let keep: Tail | undefined
      for (let i = recent.length - 1; i >= 0; i--) {
        const turn = recent[i]!
        // estimate lazily so cost stays proportional to the retained tail, not the whole session
        const size = yield* estimate({
          messages: input.messages.slice(turn.start, turn.end),
          model: input.model,
        })
        if (total + size <= budget) {
          total += size
          keep = { start: turn.start, id: turn.id }
          continue
        }
        const remaining = budget - total
        const split = yield* splitTurn({
          messages: input.messages,
          turn,
          model: input.model,
          budget: remaining,
          estimate,
        })
        if (split) keep = split
        else if (!keep) {
          yield* Effect.logInfo("tail fallback", { budget, size, total })
        }
        break
      }

      if (!keep || keep.start === 0) return { head: input.messages, tail_start_id: undefined }
      return {
        head: input.messages.slice(0, keep.start),
        tail_start_id: keep.id,
      }
    })

    // goes backwards through parts until there are PRUNE_PROTECT tokens worth of tool
    // calls, then erases output of older tool calls to free context space
    const prune = Effect.fn("SessionCompaction.prune")(function* (input: { sessionID: SessionID }) {
      const cfg = yield* config.get()
      if (!cfg.compaction?.prune) return
      yield* Effect.logInfo("pruning")

      const msgs = yield* session
        .messages({ sessionID: input.sessionID })
        .pipe(Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed(undefined)))
      if (!msgs) return

      let total = 0
      let pruned = 0
      const toPrune: SessionV1.ToolPart[] = []
      let turns = 0

      loop: for (let msgIndex = msgs.length - 1; msgIndex >= 0; msgIndex--) {
        const msg = msgs[msgIndex]
        if (msg.info.role === "user") turns++
        if (turns < 2) continue
        if (msg.info.role === "assistant" && msg.info.summary) break loop
        for (let partIndex = msg.parts.length - 1; partIndex >= 0; partIndex--) {
          const part = msg.parts[partIndex]
          if (part.type !== "tool") continue
          if (part.state.status !== "completed") continue
          if (PRUNE_PROTECTED_TOOLS.includes(part.tool)) continue
          if (part.state.time.compacted) break loop
          const estimate = Token.estimate(part.state.output)
          total += estimate
          if (total <= PRUNE_PROTECT) continue
          pruned += estimate
          toPrune.push(part)
        }
      }

      yield* Effect.logInfo("found", { pruned, total })
      if (pruned > PRUNE_MINIMUM) {
        for (const part of toPrune) {
          if (part.state.status === "completed") {
            part.state.time.compacted = Date.now()
            yield* session.updatePart(part)
          }
        }
        yield* Effect.logInfo("pruned", { count: toPrune.length })
      }
    })

    const nextTime = (sessionID: SessionID) => MessageV2.nextTime(sessionID).pipe(Effect.provideService(Database.Service, database))

    const processCompaction = Effect.fn("SessionCompaction.process")(function* (input: ProcessInput) {
      const halted = yield* Deferred.make<Halt>()
      const paused = yield* Deferred.make<void>()
      const known = new Set(input.messages.map((item) => item.info.id))
      const { auto } = input.part ?? input
      // The turn can go on without a compaction it only needs soon, so a person who writes meanwhile does not wait for
      // more attempts. One a person asked for, or without which no step fits, is tried to the end.
      const yields = auto && !input.needed
      return yield* Effect.acquireUseRelease(
        events.listen((event) => {
          if (event.type === SessionPause.Event.Updated.type) {
            const { sessionID, pause } = event.data as typeof SessionPause.Event.Updated.data.Type
            if (sessionID !== input.sessionID || !pause) return Effect.void
            // Whoever sees `paused` can rely on `halted` as well.
            return Deferred.succeed(halted, "paused").pipe(Effect.andThen(Deferred.succeed(paused, undefined)))
          }
          if (!yields || event.type !== SessionV1.Event.PartUpdated.type) return Effect.void
          const { part } = event.data as typeof SessionV1.Event.PartUpdated.data.Type
          if (part.sessionID !== input.sessionID || known.has(part.messageID)) return Effect.void
          return MessageV2.get({ sessionID: input.sessionID, messageID: part.messageID }).pipe(
            Effect.provideService(Database.Service, database),
            Effect.flatMap((item) => (isPersonsInput(item) ? Deferred.succeed(halted, "put-off") : Effect.void)),
            Effect.ignore,
          )
        }),
        () => tries(input, { halted, paused, known }).pipe(Effect.onError((cause) =>
          // Only an engine that went away leaves the request open. After a failure the summary stays unfinished and the
          // next run makes it again, whichever engine that is.
          Cause.hasInterrupts(cause) ? Effect.void : close(input))),
        (unlisten) => unlisten,
      )
    })

    const close = Effect.fnUntraced(function* (input: ProcessInput) {
      const messageID = input.part ? input.part.messageID : input.parentID
      const request = yield* MessageV2.get({ sessionID: input.sessionID, messageID }).pipe(
        Effect.provideService(Database.Service, database),
        Effect.option,
      )
      if (Option.isSome(request)) for (const { part, engine } of openParts(request.value))
        if ((yield* Engine.livesElsewhere(engine)) === false) yield* session.updatePart(closedPart(part))
    })

    const tries = Effect.fnUntraced(function* (input: ProcessInput, shared: Pick<Try, "halted" | "paused" | "known">) {
      const first = yield* attempt(input, shared)
      if (first.kind !== "failed") return yield* over(input.sessionID, first)
      const firstFailedAt = Date.now()
      const cuts = new Set(OLDER_SHARES.map((share) => SummaryRequest.cutBack(first.head, share)))
      const further: { readonly cut?: MessageID }[] = [
        ...(first.repeatable ? [{}] : []),
        ...[...cuts].flatMap((index) => (index === undefined ? [] : [{ cut: first.head[index].info.id }])),
      ]
      let failure: Failure = first
      let attempts = 1
      for (const { cut } of further) {
        if (failure.fault) break
        if (yield* pauses.get(input.sessionID)) return yield* halt({ ...failure, kind: "paused" })
        if (yield* Deferred.isDone(shared.halted)) return yield* halt({ ...failure, kind: yield* haltOf(shared) })
        yield* Effect.logWarning("compaction failed, trying again", {
          "session.id": input.sessionID, attempts, cut, error: failure.error,
        })
        const next = yield* attempt(input, { ...shared, after: failure, cut })
        if (next.kind !== "failed") return yield* over(input.sessionID, next)
        failure = next
        attempts++
      }
      const { message, open } = failure
      // Without a finish the request waits, and the next run takes it up again: one the turn cannot go on without does.
      if (failure.fault || input.needed) delete message.finish
      else message.finish = "error"
      message.time.completed ??= endOf(message)
      yield* session.updateMessage(message)
      yield* session.updatePart(closedPart(open))
      if (message.error) yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: message.error })
      if (failure.fault) return "stop" as const
      yield* settled({
        sessionID: input.sessionID, model: { providerID: message.providerID, modelID: message.modelID },
        outcome: "failed", attempts, error: failure.error, firstFailedAt, failedAt: Date.now(),
      })
      return "failed" as const
    })

    const over = (sessionID: SessionID, result: Exclude<Effect.Success<ReturnType<typeof attempt>>, Failure>) =>
      result.kind === "done" ? succeeded(sessionID, result.message)
        : result.kind === "superseded" ? Effect.succeed(result.kind) : halt(result)

    const succeeded = (sessionID: SessionID, { providerID, modelID }: SessionV1.Assistant) =>
      settled({ sessionID, model: { providerID, modelID }, outcome: "succeeded" }).pipe(Effect.as("continue" as const))

    // The compaction is over either way, so neither a plugin that cannot take the news nor a slow one holds up the turn.
    const settled = (input: Parameters<Required<Hooks>["experimental.compaction.settled"]>[0]) =>
      plugin.trigger("experimental.compaction.settled", input, {}).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logError("a plugin failed on the end of a compaction", { "session.id": input.sessionID, cause: Cause.pretty(cause) }),
        ),
        (work) => OwnerQuiescence.fork(work, scope, true),
      )

    /** A pause wins over a person's prompt, whichever came first. */
    const haltOf = Effect.fnUntraced(function* ({ halted, paused }: Pick<Try, "halted" | "paused">) {
      return (yield* Deferred.isDone(paused)) ? "paused" as const : yield* Deferred.await(halted)
    })

    const halt = Effect.fnUntraced(function* ({ kind, message, open }: Unfinished & { readonly kind: Halt }) {
      if (kind === "paused") {
        // The request waits like one the pause came before: the turn it cut into goes on from its own newest step.
        // A snapshot that ended after the message is gone would fail, and the next tool would hear of that.
        yield* processors.discardSnapshots(message)
        yield* session.removeMessage({ sessionID: message.sessionID, messageID: message.id })
        yield* session.updatePart(closedPart(open))
        return "paused" as const
      }
      // Not an error to tell the person about: the turn goes on, now with what they wrote.
      message.error = new NamedError.Unknown({ message: PUT_OFF }).toObject()
      message.finish = "error"
      message.time.completed ??= endOf(message)
      yield* session.updateMessage(message)
      yield* session.updatePart(closedPart(open))
      return "stop" as const
    })

    const attempt = Effect.fn("SessionCompaction.attempt")(function* (input: ProcessInput, current: Try) {
      const parentID = input.part ? input.part.messageID : input.parentID
      const { auto, overflow } = input.part ?? input
      const parent = input.messages.findLast((m) => m.info.id === parentID)
      if (!parent || parent.info.role !== "user") {
        throw new Error(`Compaction parent must be a user message: ${parentID}`)
      }
      // An automatic compaction left pending keeps its request's stamp forever otherwise: msg_28dacada3001 (2026-12-19)
      // retried a spent GPT route three times after ses_db3847fb5ffe had moved to Claude. A one-turn prompt never was on
      // the session's profile, so its work goes on on its own.
      const userMessage = auto && input.route && !(input.asked && MessageV2.isOneTurn(input.asked))
        ? { ...parent.info, agent: input.route.agent, model: input.route.model }
        : parent.info
      const compactionPart = input.part ?? MessageV2.ownedCompactionPart(parent.parts) ??
        parent.parts.find((part) => part.type === "compaction")

      // A killed engine leaves the summary it was writing without a word about that. It stays, as another machine can hold
      // a copy, but reads like one whose engine shut down in good order.
      const cutOff = input.messages.filter(({ info }) =>
        info.role === "assistant" && info.summary && info.parentID === parentID && !info.finish && !info.error)
      // One that is still being written by an engine that lives, or may live, is not this one's to end. This one writes its
      // own beside it.
      const marks = current.after ? [] : openParts(parent)
      const living = yield* Effect.filter(marks, ({ engine }) =>
        Engine.livesElsewhere(engine).pipe(Effect.map((lives) => lives !== false)))
      if (!current.after && !living.length) for (const { info } of cutOff)
        if (info.role === "assistant") yield* session.updateMessage(MessageV2.cutOffSummary(info))
      const all = cutOff.length ? input.messages.filter((msg) => !cutOff.includes(msg)) : input.messages
      let messages = all
      let replay:
        | {
            info: SessionV1.User
            parts: SessionV1.Part[]
          }
        | undefined
      let unanswered = false
      if (overflow) {
        const before = all.slice(0, all.findIndex((m) => m.info.id === parentID))
        const prompts = before.filter((m) =>
          m.info.role === "user" && !m.parts.some((p) => p.type === "compaction") && !MessageV2.isNotice(m))
        // The one the refused step answered. Behind it, prompts can wait that the step has not read.
        const answered = MessageV2.latest(MessageV2.withoutFailedCompactions(before)).assistant?.parentID
        const refused = prompts.find((m) => m.info.id === answered) ?? prompts.at(-1)
        const own = before.filter((m) => m.info.role === "assistant" && m.info.parentID === refused?.info.id)
        // Asked again, the prompt starts over: what its tools did would be neither in the summary nor behind it, and the
        // model would do it a second time. Then its turn is summarized with the rest and goes on instead.
        if (refused?.info.role === "user" && !own.some((m) => m.parts.some(MessageV2.mayHaveRun))) {
          // With a cut it is among what stays, so it is not asked a second time.
          unanswered = current.cut !== undefined
          if (!unanswered) {
            replay = { info: refused.info, parts: refused.parts }
            messages = before.filter((m) => m !== refused && !own.includes(m))
          }
        }
        const hasContent =
          replay && messages.some((m) => m.info.role === "user" && !m.parts.some((p) => p.type === "compaction"))
        if (!hasContent) {
          replay = undefined
          messages = all
        }
      }

      const agent = yield* agents.get("compaction")
      const model = agent.model
        ? yield* provider.getModel(agent.model.providerID, agent.model.modelID).pipe(Effect.orDie)
        : yield* provider.getModel(userMessage.model.providerID, userMessage.model.modelID).pipe(Effect.orDie)
      const cfg = yield* config.get()
      const deferred = new Set(input.deferQueued ? queuedPrompts(messages, parentID).map((msg) => msg.info.id) : [])
      for (const id of input.profileDeferred ?? []) deferred.add(id)
      const queued = input.messages.filter((msg) => deferred.has(msg.info.id) && msg.info.id !== replay?.info.id)
      const history = MessageV2.withoutFailedCompactions(messages).filter(
        (msg) => !deferred.has(msg.info.id) && !(compactionPart && msg.info.id === parentID),
      )
      const prior = completedCompactions(history)
      const hidden = new Set(prior.flatMap((item) => [item.userIndex, item.assistantIndex]))
      const newest = MessageV2.newestSummary(prior.map((item) => history[item.assistantIndex]))
      const previousSummary = newest && summaryText(newest)
      const visible = history.filter((_, index) => !hidden.has(index))
      // A command can be stored, and have run, behind a request that still waits. The history is cut at the request, so
      // what is newer stays as it is: it is neither summarized nor a place where the kept tail can start.
      const behind = (msg: SessionV1.WithParts) => compactionPart !== undefined && MessageV2.isAfter(msg.info, parent.info)
      const resume = !input.ended && (auto || input.resume === true)
      // The compaction writes a request to go on itself. One that no step has read yet would be there twice, so the new one
      // takes its place once the summary is stored.
      const replaced = resume && !replay && !compactionPart?.cut
        ? unreadContinuations(visible.filter((msg) => !behind(msg)), input.linked === true) : []
      const older = visible.filter((msg) => !behind(msg) && !replaced.includes(msg))
      // An overflow replay takes its messages from before the request only.
      const newer = (replay ? MessageV2.withoutFailedCompactions(input.messages).filter((msg) => !deferred.has(msg.info.id)) : visible)
        .filter(behind)
      // `cut` checked the message; a revert or removal since then leaves nothing to cut at, so the usual tail applies.
      // The place of a later try is named from what the one before was to summarize, which can differ from `older`.
      const wanted = current.cut ?? compactionPart?.cut
      const cursor = [...visible, ...queued].find((msg) => msg.info.id === wanted && !behind(msg))
      const cutIndex = cursor ? older.findIndex((msg) => !MessageV2.isAfter(cursor.info, msg.info)) : -1
      const headEnd = cursor && cutIndex === -1 ? older.length : cutIndex
      const cut = headEnd > 0 ? cursor : undefined
      // The tail reaches up to the compaction, so with one the prompt would be there twice, once with the media it was
      // refused for.
      const selected = cut
        ? { head: older.slice(0, headEnd), tail_start_id: older[headEnd]?.info.id }
        : replay ? { head: older, tail_start_id: undefined }
        : yield* select({
            messages: older,
            cfg,
            model,
          }).pipe(Busy.track("compaction.select", { detail: `${older.length} messages` }))
      /*
       * What the conversation keeps verbatim after a successful compaction, in continuation order: the tail
       * past the summarized head (only when the compaction message records where it starts), what was stored
       * after the request, the overflow replay (re-added only for an auto or resumed compaction), and the
       * queued prompts moved behind the summary. A plugin projecting the prior summary needs this to know
       * which facts survive without it.
       */
      const retained = [
        ...(compactionPart && selected.tail_start_id ? older.slice(selected.head.length) : []),
        ...newer,
        ...(replay && (auto || input.resume) ? [replay] : []),
        ...queued,
      ].flatMap((msg) => {
        const text = SummaryRequest.render(SummaryRequest.segments([msg]))
        if (!text) return []
        const rawText =
          msg.info.role === "user"
            ? msg.parts
                .flatMap((part) =>
                  part.type === "text" && !part.synthetic && !part.ignored && part.text ? [part.text] : [],
                )
                .join("\n\n")
            : ""
        return [{ id: msg.info.id, role: msg.info.role, text, ...(rawText ? { rawText } : {}) }]
      })
      // A manual compaction carries the TUI's model without its variant, so a turn it interrupted continues as
      // that turn's own prompt did.
      const continuationID = compactionPart?.continuation_message_id ??
        (!auto && input.resume ? MessageV2.latest(history).assistant?.parentID : undefined)
      // A linked turn's continuation names its linked input, which an earlier summary may have taken out of the messages.
      const continuationMsg = continuationID
        ? input.messages.find((msg) => msg.info.id === continuationID) ?? Option.getOrUndefined(yield* MessageV2.get({
            sessionID: input.sessionID, messageID: continuationID,
          }).pipe(Effect.provideService(Database.Service, database), Effect.option))
        : undefined
      const continuationUser = continuationMsg && !MessageV2.isNotice(continuationMsg) ? continuationMsg : undefined
      const continueAs = auto
        ? userMessage
        : continuationUser?.info.role === "user" && !isMachineInput(continuationUser)
          ? continuationUser.info
          : (history
            .flatMap((msg) =>
              msg.info.role === "user" && !MessageV2.isNotice(msg) && !isMachineInput(msg) &&
                !msg.parts.some((part) => part.type === "compaction")
                ? [msg.info]
                : [],
            )
            .reduce<SessionV1.User | undefined>(
              (newest, info) => (!newest || info.time.created >= newest.time.created ? info : newest),
              undefined,
            ) ?? userMessage)
      const continued = input.owes ?? (continuationUser?.info.role === "user" ? continuationUser.info : undefined)
      const continuationOrigin = continued && MessageV2.storedPromptOrigin(continued)
      const conversationModel = yield* provider
        .getModel(continueAs.model.providerID, continueAs.model.modelID)
        .pipe(Effect.catch(() => Effect.succeed(undefined)))
      const transform = Effect.fnUntraced(function* (messages: SessionV1.WithParts[], context: { compactionID?: string }) {
        const output = yield* plugin.trigger("experimental.chat.messages.transform", context, { messages: structuredClone(messages) })
        return output.messages
      })
      // The summary (including provider retries) and hook readers share this one transform of the head.
      const transformedHead = yield* Effect.cached(transform(selected.head, {}))
      const transformedHeadIndex = yield* Effect.cached(transformedHead.pipe(Effect.map(indexTransformed)))
      const headByID = new Map(selected.head.map((msg) => [msg.info.id, msg]))
      const bridge = yield* EffectBridge.make()
      const projected = new Map<string, ReturnType<typeof projectHistoricalPrompt> | undefined>()
      const decodeID = Schema.decodeUnknownOption(MessageID)
      let hookOpen = true
      let pending = Promise.resolve()
      const transformHistoricalPrompts = (messageIDs: readonly string[]) => {
        const requested = [...new Set(messageIDs)]
        const result = pending.then(() => bridge.promise(Effect.gen(function* () {
          if (!hookOpen) return []
          const sources: SessionV1.WithParts[] = []
          for (const id of requested) {
            if (projected.has(id)) continue
            const parsed = decodeID(id)
            if (Option.isNone(parsed)) continue
            const source = headByID.get(parsed.value) ?? (yield* MessageV2.getUserText({ sessionID: input.sessionID, messageID: parsed.value }).pipe(
              Effect.provideService(Database.Service, database),
            ))
            if (source?.info.role !== "user" || source.info.id !== id || source.info.sessionID !== input.sessionID) {
              projected.set(id, undefined)
              continue
            }
            sources.push(source)
          }
          const outside = sources.filter((msg) => !headByID.has(msg.info.id))
          const head = sources.length > outside.length ? yield* transformedHeadIndex : undefined
          const historical = outside.length
            ? indexTransformed(yield* transform(outside.sort((a, b) => compareMessageTime(a.info, b.info)), { compactionID: parentID }))
            : undefined
          for (const source of sources) {
            const id = source.info.id
            const result = headByID.has(id) ? head : historical
            projected.set(id, projectHistoricalPrompt(source, result?.get(id)))
          }
          return structuredClone(requested.flatMap((id) => projected.get(id) ?? []))
        })))
        pending = result.then(() => undefined, () => undefined)
        return result
      }
      // Not a race: that would not wait for the interrupted request to say on its message that it was.
      const until = Effect.fnUntraced(function* <A, E, R, H>(halted: Deferred.Deferred<H>, attempt: Effect.Effect<A, E, R>) {
        const request = yield* attempt.pipe(Effect.forkChild)
        const stop = Fiber.interrupt(request)
        const watcher = yield* Deferred.await(halted).pipe(Effect.andThen(stop), Effect.forkChild)
        const exit = yield* Fiber.await(request).pipe(
          Effect.onInterrupt(() => stop),
          Effect.ensuring(Fiber.interrupt(watcher)),
        )
        if (Exit.isFailure(exit) && (yield* Deferred.isDone(halted))) return "halted" as const
        return yield* exit
      })
      const prepare = Effect.gen(function* () {
        // Allow plugins to inject context, replace the compaction prompt, or project the prior summary.
        const compacting = yield* plugin.trigger<"experimental.session.compacting">(
          "experimental.session.compacting",
          {
            sessionID: input.sessionID,
            previousSummary,
            model: hookModel(model),
            conversationModel: conversationModel && hookModel(conversationModel),
            retainedMessages: retained,
            transformHistoricalPrompts,
          },
          { context: [], prompt: undefined, previousSummary, stopSequences: [] },
        ).pipe(Effect.ensuring(Effect.sync(() => { hookOpen = false })))
        return { compacting, msgs: yield* transformedHead }
      })
      const { after } = current
      // A plugin that prepared the first try and cannot prepare this one fails it like the one before.
      const prepared = yield* after
        ? until(current.halted, prepare).pipe(Effect.catchCauseIf(
            (cause) => !Cause.hasInterrupts(cause),
            (cause) => Effect.logError("a compaction could not be prepared again", {
              "session.id": input.sessionID, cause: Cause.pretty(cause),
            }).pipe(Effect.as("failed" as const)),
          ))
        : prepare
      if (prepared === "halted") return { kind: yield* haltOf(current), message: after!.message, open: after!.open }
      if (prepared === "failed") return after!
      const { compacting, msgs } = prepared
      const ask = (conversation: string, previousSummary: string | undefined, part: number) =>
        (compacting.prompt
          ? [
              compacting.prompt,
              // A plugin's own prompt knows the summary from before this compaction, not the one of its earlier parts.
              part > 1 && `The parts before this one are summarized here:\n\n<prior-summary>\n${previousSummary}\n</prior-summary>`,
              "The following is the conversation history:",
              conversation,
            ]
          : [buildPrompt({ previousSummary, context: [conversation] }), ...compacting.context]
        )
          .filter(Boolean)
          .join("\n\n")
      const ctx = yield* InstanceState.context
      const msg: SessionV1.Assistant = current.after?.message ?? {
        id: MessageID.ascending(),
        role: "assistant",
        parentID,
        sessionID: input.sessionID,
        mode: "compaction",
        agent: "compaction",
        variant: userMessage.model.variant,
        summary: true,
        path: {
          cwd: ctx.directory,
          root: ctx.worktree,
        },
        cost: 0,
        tokens: {
          output: 0,
          input: 0,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        modelID: model.id,
        providerID: model.providerID,
        time: { created: yield* nextTime(input.sessionID) },
      }
      // Drops what a refused request or an earlier part or try left in the message, which goes on being written.
      const takeText = Effect.gen(function* () {
        const { parts } = yield* MessageV2.get({ sessionID: input.sessionID, messageID: msg.id }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.orDie,
        )
        const texts = parts.filter((part) => part.type === "text" || part.type === "reasoning")
        for (const part of texts)
          yield* session.removePart({ sessionID: input.sessionID, messageID: msg.id, partID: part.id })
        delete msg.finish
        delete msg.historyOmitted
        delete msg.time.completed
        delete msg.error
        yield* session.updateMessage(msg)
        return texts.flatMap((part) => (part.type === "text" ? [part.text.trim()] : [])).filter(Boolean).join("\n\n")
      })
      if (current.after) yield* takeText
      // The request stays open for all tries at it, up to the end of the last one.
      const open = current.after?.open ?? (yield* session.updatePart(openPart({ sessionID: input.sessionID, messageID: parentID })))
      if (!current.after) {
        for (const { part } of marks) if (!living.some((mark) => mark.part === part))
          yield* session.updatePart(closedPart(part))
        current.known.add(msg.id)
        yield* session.createMessage(msg)
      }
      // Made for the first request, whose end closes it. A try that is over before it sends one leaves nothing open.
      const summarizer = yield* Effect.cached(processors.create({
        assistantMessage: msg,
        sessionID: input.sessionID,
        model,
        stopSequences: compacting.stopSequences,
      }))
      const summarized = yield* SummaryRequest.summarize({
        messages: msgs,
        limit: Math.min(requestLimit(cfg, model), current.after?.limit ?? Infinity),
        previousSummary: compacting.previousSummary,
        ask,
        send: Effect.fnUntraced(function* (request) {
          const again = request.refused > 0 || current.after !== undefined
          if (again && (yield* Deferred.isDone(current.halted))) return { kind: "put-off" as const }
          // A pause lets the first request finish, like any step, but no later part of the same summary.
          const later = request.part > 1
          if (later && (yield* Deferred.isDone(current.paused))) return { kind: "put-off" as const }
          if (request.refused) yield* takeText
          const draft = request.part < request.parts
          const processor = yield* summarizer
          const sending = processor.process(
            {
              user: userMessage,
              agent,
              sessionID: input.sessionID,
              meridianPurpose: "compaction",
              tools: {},
              system: [],
              messages: [{ role: "user", content: [{ type: "text", text: request.text }] }],
              model,
            },
            { draft, deferCompletion: true, dropped: Deferred.isDone(current.halted) },
          )
          const result = yield* (again ? until(current.halted, sending) : later ? until(current.paused, sending) : sending).pipe(
            request.parts > 1 || again
              ? Busy.track("compaction.part", {
                  session: input.sessionID,
                  detail: [
                    `${request.part} of ${request.parts}`,
                    ...(cut && current.cut ? ["older messages only"] : current.after ? ["second try"] : []),
                    ...(request.refused ? [`smaller request ${request.refused}`] : []),
                  ].join(", "),
                })
              : (effect) => effect,
          )
          if (result === "halted") return { kind: "put-off" as const }
          if (result === "compact") return { kind: "too-large" as const, message: processor.overflow }
          if (result !== "continue" || msg.error) return { kind: "failed" as const }
          // Written without the messages Meridian left out, it must not take the place of the whole conversation.
          if (msg.historyOmitted) return { kind: "too-large" as const }
          if (!draft) return { kind: "written" as const, text: "" }
          const text = yield* takeText
          if (text) return { kind: "written" as const, text }
          msg.error = new NamedError.Unknown({
            message: `The model wrote nothing for part ${request.part} of ${request.parts} of the summary`,
          }).toObject()
          return { kind: "failed" as const }
        }),
      })

      if (summarized.kind === "put-off")
        return { kind: yield* haltOf(current), message: msg, open }
      const head = compactionPart ? selected.head : []
      if (summarized.kind === "too-large" || summarized.kind === "too-many") {
        // A summary of only a part isn't used, so nobody should read it as the summary either.
        const cutShort = msg.historyOmitted !== undefined
        if (cutShort) yield* takeText
        const error = new SessionV1.ContextOverflowError({
          message: summarized.kind === "too-many"
            ? `Session too large to compact: summarizing it would take more than ${SummaryRequest.MAX_PARTS} requests. Compact before an earlier message, or switch to a model with a larger context`
            : cutShort
            ? "Session too large to compact: Meridian left part of the conversation out of the request for a summary, also after making it smaller, so the summary was not used and the conversation stays as it is. Compact before an earlier message, or switch to a model with a larger context"
            : replay
            ? "Conversation history too large to compact - exceeds model context limit"
            : "Session too large to compact - context exceeds model limit even after stripping media",
        }).toObject()
        msg.error = error
        const said = summarized.kind === "too-large" ? summarized.message : undefined
        return {
          kind: "failed" as const, message: msg, open, error: said || error.data.message, fault: false, head,
          repeatable: summarized.kind === "too-large",
          limit: summarized.limit,
        }
      }
      if (summarized.kind === "written" && !msg.finish)
        msg.error = new NamedError.Unknown({ message: "The summary stream ended without a finish" }).toObject()
      if (summarized.kind === "failed" || msg.error) {
        const { error } = msg
        const said: Record<string, unknown> = error?.data ?? {}
        return {
          kind: "failed" as const, message: msg, open, head, limit: summarized.limit,
          error: [said.message, said.responseBody].filter((text) => typeof text === "string" && text).join("\n"),
          fault: !error || SessionRetry.isFault(error, model.providerID),
          repeatable: true,
        }
      }
      const notes: SessionV1.TextPart[] = []
      if (summarized.note)
        notes.push({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: input.sessionID,
          type: "text",
          text: summarized.note,
          time: { start: Date.now(), end: Date.now() },
        })

      // A compaction made again writes over the note of the lost one: no row is removed, as with its mark. An empty note
      // says nothing to the model, for when the message it was cut at is gone by now.
      const lostNote = parent.parts.find(MessageV2.isCompactionNote)
      if (!cut && lostNote?.type === "text") yield* session.updatePart({ ...lostNote, text: "" })
      if (cut) {
        notes.push({
          id: lostNote?.id ?? PartID.ascending(),
          messageID: parentID,
          sessionID: input.sessionID,
          type: "text",
          synthetic: true,
          metadata: { compaction_note: true },
          text: cutNote({
            at: Date.now(),
            held: [...older.slice(headEnd), ...queued.filter((msg) => !behind(msg) && !MessageV2.isAfter(cut.info, msg.info))],
            failed: [
              ...messages.slice(messages.findIndex((msg) => msg.info.id === cut.info.id)),
              ...(input.settled ?? []).filter((msg) => MessageV2.isAfter(msg.info, cut.info)),
            ].filter((msg) => msg.info.role === "assistant" && msg.info.summary && msg.info.error).length,
          }),
        })
      }

      const tailStart = compactionPart && selected.tail_start_id && compactionPart.tail_start_id !== selected.tail_start_id
        ? { part: compactionPart, id: selected.tail_start_id } : undefined
      let committed = false
      // Committed can also mean that another engine's summary counts and this one is over.
      let counts = false
      const writeBoundary = (waits: "canceled" | "owed" | undefined) =>
        settleContinuation({
          sessionID: input.sessionID, source: continueAs, rule: queueRule(cfg), origin: continuationOrigin,
          asked: continued ?? input.asked,
          claim: input.claimQueued,
          onContinuation: input.onContinuation,
          onMoved: input.onMoved,
          onReplayed: input.onReplayed,
          onFinished: (mark) => {
            counts = mark !== undefined
            input.onFinished?.(mark)
          },
          linked: input.linked,
          onCommit: () => { committed = true },
          open,
          boundary: {
            kind: "summarized", summary: msg, notes, queued, resume, replay, replaced, turn: input.turn,
            // Media in what a cut keeps are still there.
            tooLarge: overflow && (!current.cut && mostlyMedia(history) ? "media" : "tokens"), waits, tailStart,
            answersOnly: input.answersOnly, unanswered,
          },
        }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.provideService(Session.Service, session),
          Effect.provideService(LiveEvents.Service, live),
          Effect.provideService(SessionPause.Service, pauses),
          Effect.provideService(Plugin.Service, plugin),
          Effect.provideService(Provider.Service, provider),
        )
      return yield* Effect.gen(function* () {
        const outcome = yield* writeBoundary(input.owes ? "owed" : undefined).pipe(Effect.tap(() => Effect.sync(() => { committed = true })))
        if (outcome === "superseded") return { kind: outcome }
        yield* events.publish(Event.Compacted, { sessionID: input.sessionID })
        return { kind: "done" as const, message: msg }
      }).pipe(Effect.onInterrupt(() => Effect.gen(function* () {
        const abort = yield* SessionAbort.metadata
        if (abort?.cause !== "cancel") return
        if (!committed) yield* writeBoundary("canceled").pipe(Effect.orDie)
        // The summary stands although its caller is gone, and no later run makes it again.
        if (counts) yield* succeeded(input.sessionID, msg)
      })))
    })

    const create = Effect.fn("SessionCompaction.create")(function* (input: {
      sessionID: SessionID
      agent: string
      model: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
      auto: boolean
      overflow?: boolean
      cut?: MessageID
      continuationMessageID?: MessageID
      created?: number
    }) {
      const created = input.created ?? (yield* nextTime(input.sessionID))
      return yield* live.guard(input.sessionID, DatabaseTransaction.batch(database.db, Effect.gen(function* () {
        const current = yield* session.get(input.sessionID).pipe(Effect.orDie)
        if (MessageHistoryState.sourceHold(current)) yield* MessageHistoryState.assertWritable(current)
        const msg = yield* session.createMessage({
          id: MessageID.ascending(),
          role: "user",
          model: input.model,
          sessionID: input.sessionID,
          agent: input.agent,
          time: { created },
        })
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: msg.sessionID,
          type: "compaction",
          auto: input.auto,
          overflow: input.overflow,
          ...(input.cut && { cut: input.cut }),
          ...(input.continuationMessageID && { continuation_message_id: input.continuationMessageID }),
        })
        return msg.id
      }))).pipe(Effect.catchTag("SqlError", Effect.die))
    })

    /** The first message a cut holds back, or nothing for a cut behind the newest one. */
    const cutStart = Effect.fnUntraced(function* (input: CutInput) {
      // The cut is a point in the conversation as the user sees it now, which a running turn keeps moving.
      yield* state.assertNotBusy(input.sessionID)
      const { revert } = yield* session.get(input.sessionID).pipe(Effect.orDie)
      const active = MessageV2.withoutFailedCompactions(
        yield* MessageV2.filterCompactedEffect(input.sessionID).pipe(Effect.provideService(Database.Service, database)),
      )
      const hidden = new Set(completedCompactions(active).flatMap((item) => [item.userIndex, item.assistantIndex]))
      const stored = active.filter((_, index) => !hidden.has(index))
      // Applying a revert whose message is gone removes nothing, so the whole conversation stays.
      const target =
        revert &&
        Option.getOrUndefined(
          yield* MessageV2.get({ sessionID: input.sessionID, messageID: revert.messageID }).pipe(
            Effect.provideService(Database.Service, database),
            Effect.option,
          ),
        )
      const reverted = target ? stored.findIndex((msg) => msg.info.id === target.info.id) : stored.length
      if (reverted === -1)
        return yield* new CutUnavailable({
          message: "Cannot compact here while a revert reaches into what is already summarized: redo or apply it first",
        })
      // A revert to a part keeps the start of its message.
      const visible = stored.slice(0, revert?.partID ? reverted + 1 : reverted)
      const index = visible.findIndex((msg) => msg.info.id === input.messageID)
      if (index === -1)
        return yield* new CutUnavailable({
          message: "Cannot compact here: this message is already summarized or no longer in the session",
        })
      const at = input.side === "before" ? index : index + 1
      if (at === 0)
        return yield* new CutUnavailable({ message: "Nothing to compact: no message comes before this one" })
      return visible[at]?.info.id
    })

    const checkCut = Effect.fn("SessionCompaction.checkCut")(function* (input: CutInput) {
      yield* cutStart(input)
    })

    const cut = Effect.fn("SessionCompaction.cut")(function* (input: Parameters<Interface["cut"]>[0]) {
      return yield* create({
        sessionID: input.sessionID,
        agent: input.agent,
        model: input.model,
        auto: false,
        cut: yield* cutStart(input),
      })
    })

    return Service.of({
      isOverflow,
      outgrown,
      prune: (input) => OwnerQuiescence.activity(prune(input)),
      process: (input) =>
        OwnerQuiescence.activity(processCompaction(input).pipe(
          Effect.onInterrupt(() => Effect.gen(function* () {
            const abort = yield* SessionAbort.metadata
            if (!input.part || abort?.cause !== "cancel") return
            yield* session.updatePart(canceledPart({
              sessionID: input.sessionID, messageID: input.part.messageID, resume: input.resume === true,
              ended: yield* SessionAbort.endsTurn,
            }))
          })),
          Busy.track("compaction.run", { session: input.sessionID }),
        )),
      create: (input) => OwnerQuiescence.activity(create(input)),
      cut: (input) => OwnerQuiescence.activity(cut(input)),
      checkCut,
    })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [
    Database.node,
    Config.node,
    Session.node,
    Agent.node,
    Plugin.node,
    SessionProcessor.node,
    Provider.node,
    EventV2Bridge.node,
    RuntimeFlags.node,
    SessionRunState.node,
    LiveEvents.node,
    SessionPause.node,
  ],
})

export * as SessionCompaction from "./compaction"
