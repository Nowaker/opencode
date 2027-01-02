import type { ToolExecutionOptions } from "ai"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Busy } from "@/busy"
import { KeyedMutex } from "@opencode-ai/core/effect/keyed-mutex"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Image } from "@/image/image"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Cause, Clock, Deferred, Effect, Exit, Fiber, Latch, Layer, Context, Schedule, Scope, Schema, Semaphore } from "effect"
import * as Stream from "effect/Stream"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { Snapshot } from "@/snapshot"
import { Session } from "./session"
import { LLM } from "./llm"
import { MessageV2 } from "./message-v2"
import { isOverflow } from "./overflow"
import { PartID } from "./schema"
import type { MessageID, SessionID } from "./schema"
import { SessionRetry } from "./retry"
import { SessionStatus } from "./status"
import { SessionPause } from "./pause"
import { SessionAbort } from "./abort"
import { SessionSummary } from "./summary"
import type { Provider } from "@/provider/provider"
import { MeridianRouting } from "@/provider/meridian-routing"
import { MeridianTiming } from "@/provider/meridian-timing"
import { Question } from "@/question"
import { FOREGROUND_ATTEMPT, FOREGROUND_RESULT_LIMIT_MS, ForegroundShellError, type ResultOwner } from "@/tool/shell/foreground"
import { ShellID } from "@/tool/shell/id"
import { ToolTimeout } from "@/tool/timeout"
import { errorMessage } from "@/util/error"
import { isRecord } from "@/util/record"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { TransactionDiagnostic } from "@opencode-ai/core/database/transaction-diagnostic"
import { LLMEvent, ToolResultValue, Usage } from "@opencode-ai/llm"
import { textStop } from "./text-stop"
import { LiveEvents } from "./live-events"

const DOOM_LOOP_THRESHOLD = 3
const SNAPSHOT_FAILURE_THRESHOLD = 3
const MAX_SNAPSHOT_FAILURE_SESSIONS = 1024
export type Result = "compact" | "stop" | "continue"

export type ToolEnginePhase =
  | { readonly phase: "waiting-for-snapshot"; readonly snapshotWaitStartedAt: number }
  | {
      readonly phase: "running"
      readonly snapshotWaitMs: number
      readonly executionStartedAt: number
      readonly snapshot?: "skipped"
    }

class SnapshotPreflightFailed extends Error {
  override readonly name = "SnapshotPreflightFailed"

  constructor() {
    super("Snapshot preflight failed; the tool was not started")
  }
}

type SnapshotWaitEffect = Effect.Effect<void | "skipped", SnapshotPreflightFailed>
type SnapshotWait = {
  readonly wait: SnapshotWaitEffect
  readonly failed: () => boolean
  readonly confirm: Effect.Effect<"skipped" | "retry" | void>
}

type SnapshotSkip = {
  readonly failed: () => boolean
  readonly retryIfRecovered: boolean
  readonly unmark: Effect.Effect<void>
}

export interface ProcessOptions {
  readonly draft?: boolean
  /** The caller goes on with the step itself when this provider fails for good before the step did anything. */
  readonly elsewhere?: boolean
  /** The step runs away from the session's own provider, where the same input is sent again only while nothing came of it. */
  readonly away?: boolean
  /** The caller stores the message's finish, and when a step without an error completed: a finished summary counts at once. */
  readonly deferCompletion?: boolean
  readonly dropped?: Effect.Effect<boolean>
  /**
   * For a step that is sent only once (`beforeDispatch` without retries): when its stream breaks after a tool ran, a new step
   * goes on from the tool's result, as after any other step. That sends the conversation as it is by then, not this request.
   */
  readonly goesOnAfterTool?: boolean
}

export interface Handle {
  readonly message: SessionV1.Assistant
  /**
   * Meridian's no-routable-account refusal that ended the step, which `process` answers with `stop`. The step is
   * not failed: the caller pauses the session and unpause runs the step again. A step without `toolCalled` is dropped
   * for that; one with it ended like one that asked for its tools, and a new step goes on from it.
   */
  readonly refusal: SessionPause.Refusal | undefined
  readonly routeRefusal: MeridianRouting.Refusal | undefined
  readonly tierRefusedBeforeInference: boolean
  readonly hasEffects: boolean
  readonly dispatchBlocked: boolean
  /** With `elsewhere`: the provider could not be reached, or failed, until its retries, if any, ran out, and nothing came of the step. */
  readonly unavailable?: boolean
  /** Whether a tool was called. `hasEffects` says so too, but also of text and reasoning. */
  readonly toolCalled: boolean
  /**
   * The stream broke after a tool of the step was called. Sending the request again would run the tool again, so the
   * step ended there like one that asked for its tools, and the caller goes on with a new step after the wait.
   */
  readonly retry: SessionRetry.Retry | undefined
  readonly updateToolCall: (
    toolCallID: string,
    update: (part: SessionV1.ToolPart) => SessionV1.ToolPart,
    tool?: string,
    attempt?: object,
  ) => Effect.Effect<SessionV1.ToolPart | undefined>
  readonly completeToolCall: (
    toolCallID: string,
    output: {
      title: string
      metadata: Record<string, any>
      output: string
      attachments?: SessionV1.FilePart[]
      hostedToolSearchOutputId?: string
    },
  ) => Effect.Effect<void>
  readonly foregroundResult?: (dispatch: {
    readonly callID: string
    readonly input: Record<string, unknown>
    readonly attempt: object
  }) => Omit<ResultOwner, "signal"> & {
    readonly stage: (output: ToolOutput) => void
    readonly completeUnclaimed: (output: ToolOutput) => Effect.Effect<void>
  }
  /** What the provider said when it refused the request for its size, which `process` answers with `compact`. */
  readonly overflow?: string | undefined
  /**
   * A `draft` leaves the message unfinished and its text to the caller: one part of a summary that others follow. Plugins
   * get to complete only the text that stays. Once `dropped` holds, an interruption is the caller's own doing, which then
   * says on the message why it ended. A cancel still counts as one.
   */
  readonly process: (streamInput: LLM.StreamInput, options?: ProcessOptions) => Effect.Effect<Result>
  /**
   * Waits for every file snapshot this session has started so far. Tools that may modify the worktree call
   * this before executing, so their changes always land after the step's "before" snapshot and after the
   * previous step's "after" snapshot.
   */
  readonly waitForSnapshots: SnapshotWaitEffect | ((signal: AbortSignal) => SnapshotWait)
  readonly skipSnapshot?: (
    signal: AbortSignal,
    mark: Effect.Effect<boolean>,
    attempt: SnapshotSkip,
  ) => Effect.Effect<boolean | "retry", SnapshotPreflightFailed>
}

type Input = {
  assistantMessage: SessionV1.Assistant
  sessionID: SessionID
  model: Provider.Model
  stopSequences?: readonly string[]
  /** Failures in a row that ended the steps before this one. They count towards its retries. */
  failures?: number
  /**
   * Asked before a failure ends the step for good. When it answers true, the caller goes on with the turn: the step then
   * ends without its error, which is neither stored nor announced.
   */
  takeFailure?: (failure: {
    readonly error: NonNullable<SessionV1.Assistant["error"]>
    readonly toolCalled: boolean
  }) => Effect.Effect<boolean>
}

export interface Interface {
  readonly create: (input: Input) => Effect.Effect<Handle>
  /** Waits for the session's background snapshot work, including the step-start, step-finish and patch parts it writes. */
  readonly settle: (sessionID: SessionID) => Effect.Effect<void>
  /** Ends a message's background snapshot work without waiting for it, so nothing more is stored on it. For a message about to be removed. */
  readonly discardSnapshots: (message: Pick<SessionV1.Assistant, "id" | "sessionID">) => Effect.Effect<void>
}

type ToolCall = {
  partID: SessionV1.ToolPart["id"]
  messageID: SessionV1.ToolPart["messageID"]
  sessionID: SessionV1.ToolPart["sessionID"]
  done: Deferred.Deferred<void>
  foregroundAttempt?: object
  raw: string
  pending?: SessionV1.ToolPart
}

type ToolOutput = Parameters<Handle["completeToolCall"]>[1]
type ForegroundPublication = {
  readonly done: ToolCall["done"]
  readonly input: Record<string, unknown>
  readonly attempt: object
  readonly startedAt: number
  readonly result: Deferred.Deferred<ToolOutput | undefined>
}
type EarlyToolResult =
  | { readonly type: "completed"; readonly output: ToolOutput }
  | { readonly type: "error"; readonly error: unknown }

type CallEnd = Extract<LLMEvent, { type: "tool-result" | "tool-error" }>

/** A call followed from its start on. */
type FollowedCall = {
  readonly tool: string
  readonly input: Record<string, unknown>
  /**
   * How it ended by itself: the event with which the stream reports that, and whether it had passed its limit. One that
   * failed because the end of the stream aborted it has none, like one that still runs.
   */
  end?: { readonly event: CallEnd; readonly at: number; readonly late: boolean }
}

// A result is stored in several steps that each take their processor's tool permit. Whoever holds it goes on without
// asking again.
const HeldToolPermit = Context.Reference<object | undefined>("@opencode/SessionProcessor/HeldToolPermit", {
  defaultValue: () => undefined,
})

type SnapshotPublication = { allowed: boolean; readonly revoked: Latch.Latch }
type SnapshotWork<A> = {
  readonly messageID: MessageID
  readonly publication: SnapshotPublication
  readonly fiber: Fiber.Fiber<A>
}

interface ProcessorContext extends Input {
  toolcalls: Record<string, ToolCall>
  shouldBreak: boolean
  snapshot: SnapshotWork<string | undefined> | undefined
  blocked: boolean
  needsCompaction: boolean
  currentText: SessionV1.TextPart | undefined
  reasoningMap: Record<string, SessionV1.ReasoningPart>
  refusal: SessionPause.Refusal | undefined
  retry: SessionRetry.Retry | undefined
  taken: boolean
}

type StreamEvent = LLMEvent
type ToolDeferral = NonNullable<ReturnType<typeof SessionPause.deferredOf>>

/** As long as the default `chunkTimeout`. */
export const STALLED_STREAM_MS = 300_000
/** How long a plugin may take over a finished text. While it does, nothing else ends the wait. */
const TEXT_HOOK_LIMIT_MS = 300_000

const UNREADABLE_END = "The tool ended, but what it returned could not be read. It may have taken effect: check before repeating it."

/** A command that was stopped at its timeout, or whose output was lost then, still has a result. */
const stoppedAtLimit = (tool: string, value: unknown) =>
  tool === ShellID.ToolID && isRecord(value) && isRecord(value.metadata) && value.metadata.timedOut === true

const endedByLimit = (error: unknown) =>
  error instanceof ToolTimeout.ExceededError ||
  (error instanceof ForegroundShellError && error.reason !== "startup-failed")

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionProcessor") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const session = yield* Session.Service
    const config = yield* Config.Service
    const snapshot = yield* Snapshot.Service
    const agents = yield* Agent.Service
    const llm = yield* LLM.Service
    const permission = yield* Permission.Service
    const plugin = yield* Plugin.Service
    const summary = yield* SessionSummary.Service
    const scope = yield* Scope.Scope
    const status = yield* SessionStatus.Service
    const image = yield* Image.Service
    const events = yield* EventV2Bridge.Service
    const database = yield* Database.Service
    const live = yield* LiveEvents.Service

    // Snapshots run in the background so they never delay the model request. Track each one until it
    // finishes publishing or the tool preflight revokes its right to publish.
    const pending = new Map<SessionID, Set<SnapshotWork<unknown>>>()
    const replacements = new WeakMap<SnapshotWork<unknown>, SnapshotWork<unknown>>()
    const publications = KeyedMutex.makeUnsafe<SessionID>()
    const snapshotFailures = new Map<SessionID, number>()

    const background = <A>(
      sessionID: SessionID,
      options: {
        readonly messageID: MessageID
        readonly enabled: () => boolean
        readonly replaces?: SnapshotWork<unknown>
      },
      work: (publication: SnapshotPublication) => Effect.Effect<A>,
    ) =>
      publications.withLock(sessionID)(
        Effect.gen(function* () {
          if (!options.enabled()) return undefined
          const publication: SnapshotPublication = { allowed: true, revoked: Latch.makeUnsafe() }
          const fiber = yield* work(publication).pipe(
            Effect.tapCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logError("snapshot failed", { "session.id": sessionID, cause: Cause.pretty(cause) }),
            ),
            Effect.forkIn(scope),
          )
          const entry = { messageID: options.messageID, publication, fiber }
          if (options.replaces) replacements.set(options.replaces, entry)
          const entries = pending.get(sessionID) ?? new Set<SnapshotWork<unknown>>()
          pending.set(sessionID, entries)
          entries.add(entry)
          fiber.addObserver(() => {
            entries.delete(entry)
            if (entries.size === 0 && pending.get(sessionID) === entries) pending.delete(sessionID)
          })
          return entry
        }),
      )

    const awaitSnapshot = <A>(entry: SnapshotWork<A>) =>
      Effect.raceFirst(entry.publication.revoked.await.pipe(Effect.as(undefined)), Fiber.await(entry.fiber))

    const settle = Effect.fn("SessionProcessor.settle")(function* (sessionID: SessionID) {
      const entries = pending.get(sessionID)
      if (entries?.size)
        yield* Effect.forEach([...entries], awaitSnapshot, { concurrency: "unbounded", discard: true }).pipe(
          Busy.track("snapshot.wait", { session: sessionID }),
        )
    })

    /** Runs inside the session's publication lock, so no write is under way when a right to publish ends. */
    const revoke = (sessionID: SessionID, entries: readonly SnapshotWork<unknown>[]) => {
      const left = pending.get(sessionID)
      for (const entry of entries) {
        entry.publication.allowed = false
        entry.publication.revoked.openUnsafe()
        left?.delete(entry)
      }
      if (left?.size === 0) pending.delete(sessionID)
      // Revocation is complete before requesting interruption; Git cleanup may still hold its store lock.
      for (const { fiber } of entries) fiber.interruptUnsafe()
    }

    const discardSnapshots: Interface["discardSnapshots"] = ({ id, sessionID }) =>
      publications.withLock(sessionID)(
        Effect.sync(() => revoke(sessionID, [...(pending.get(sessionID) ?? [])].filter((entry) => entry.messageID === id))),
      )

    const hashOf = (entry: SnapshotWork<string | undefined>) =>
      awaitSnapshot(entry).pipe(Effect.map((exit) => (exit && Exit.isSuccess(exit) ? exit.value : undefined)))

    const create = Effect.fn("SessionProcessor.create")(function* (input: Input) {
      const stopSequences = input.stopSequences?.length ? input.stopSequences : undefined
      const failures = input.failures ?? 0
      let boundary = stopSequences && textStop(stopSequences)
      let stopped: number | undefined
      let acceptedNarrative = false
      let completingText = false
      let draft = false
      let deferCompletion = false
      const storedMessage = () => {
        const message = ctx.assistantMessage
        if (!deferCompletion) return message
        return { ...message, finish: undefined, time: message.error ? message.time : { created: message.time.created } }
      }
      let overflow: string | undefined
      let hasEffects = false
      let dispatchBlocked = false
      let elsewhere = false
      let away = false
      let unavailable = false
      let routeRefusal: MeridianRouting.Refusal | undefined
      let tierRefusedBeforeInference = false
      let attempts = 0
      let singleDispatch = false
      let goesOnAfterTool = false
      let toolCalled = false
      let hostedCalled = false
      let streamAttempt: object | undefined
      // The model request of the current attempt and what it is doing: waiting for its first byte, reasoning, text.
      let request: Busy.Span | undefined
      let phase: Busy.Span | undefined
      let retryWait: Busy.Span | undefined
      // When the current attempt's request left for Meridian, and what Meridian said it spent on its own stages.
      let meridian: { sent: number; ms?: number; batches: { at: number; timing: MeridianTiming.Timing }[] } | undefined
      // Server-Timing carries durations only, and a batch ended when it arrived, unless it arrived together with the
      // next one (Bun.serve before 1.5.0 holds a stream's headers back until its first body chunk): then it ended
      // where the next began. So a request's batches are laid out backward from the last, once it has them all.
      const layMeridian = (wait: Busy.Span | undefined) => {
        if (!meridian?.batches.length || !wait || wait.closed) return
        const ends: number[] = []
        meridian.batches.reduceRight((limit, batch, index) => {
          ends[index] = Math.min(batch.at, limit)
          return ends[index] - batch.timing.stages.reduce((sum, stage) => sum + stage.ms, 0)
        }, Infinity)
        // Recorded in the order Meridian sent them, so the log reads header first.
        meridian.batches.forEach((batch, index) => {
          const end = ends[index]
          batch.timing.stages.reduce((start, stage) => {
            Busy.record(stage.name, { parent: wait, start: Math.round(start), end: Math.round(start + stage.ms) })
            return start + stage.ms
          }, end - batch.timing.stages.reduce((sum, stage) => sum + stage.ms, 0))
          for (const info of batch.timing.info)
            if (info.ms !== undefined)
              Busy.record(info.name, { parent: wait, start: Math.round(end - info.ms), end: Math.round(end), detail: info.desc })
        })
        meridian.batches = []
      }
      const setPhase = (name: string | undefined, detail?: string) => {
        if (!request || request.closed) return
        if (phase?.name === "llm.wait") layMeridian(phase)
        if (phase?.name === "llm.wait" && !phase.closed && meridian?.ms !== undefined) {
          // From the request leaving to its first content, what Meridian's stages do not cover was the network's and
          // the model's: opencode's own derivation, not a Meridian stage.
          const end = Date.now()
          Busy.record("llm.upstream.derived", {
            parent: phase,
            start: end - Math.max(0, Math.round(end - meridian.sent - meridian.ms)),
            end,
          })
        }
        phase = name ? Busy.swap(phase, name, { parent: request, detail }) : (Busy.exit(phase), undefined)
        Busy.focus(request, phase)
      }
      const observeTool = <Args extends unknown[], A>(callback: (...args: Args) => A) =>
        function (this: unknown, ...args: Args): A {
          hasEffects = true
          return callback.apply(this, args)
        }
      // Start the snapshot before the LLM stream starts. The AI SDK may execute tools internally before
      // emitting start-step events, so starting it inside the event handler can be too late. Tools that may
      // write wait for it through waitForSnapshots; the model request and read-only tools do not.
      let snapshotSkipped = false
      const snapshotAllowed = () => !snapshotSkipped
      const publish = { messageID: input.assistantMessage.id, enabled: snapshotAllowed }
      const snapshotLock = publications.withLock(input.sessionID)
      const ctx: ProcessorContext = {
        assistantMessage: input.assistantMessage,
        sessionID: input.sessionID,
        model: input.model,
        toolcalls: {},
        shouldBreak: false,
        snapshot: yield* background(input.sessionID, publish, () => snapshot.track(input.sessionID)),
        blocked: false,
        needsCompaction: false,
        currentText: undefined,
        reasoningMap: {},
        refusal: undefined,
        retry: undefined,
        taken: false,
      }
      // Meridian's answer to one attempt. The stages it reports, in its response headers and then in body comments
      // when a Claude stream flushed its headers before the model was started, become finished spans under the wait
      // (laid out by `layMeridian`). Once Meridian has said all it will, the rest of the wait after a 2xx is the model's.
      const observeMeridian = (
        span: Busy.Span | undefined,
        wait: Busy.Span | undefined,
        requestID: string,
        ignored: string[],
      ): MeridianTiming.Observer => {
        // A figure without a duration (`meridian-info.attempts;desc="2"`) would be an empty span; the wait carries it.
        const notes: string[] = []
        let ok = false
        // The attempt's own entry. An older attempt that is still being read is not the one whose answer is stored.
        let own: typeof meridian
        const current = () => own !== undefined && own === meridian
        const take = (timing: MeridianTiming.Timing) => {
          ignored.push(...timing.ignored)
          if (!wait || wait.closed || !meridian) return false
          meridian.batches.push({ at: Date.now(), timing })
          if (timing.stages.length) meridian.ms = (meridian.ms ?? 0) + timing.stages.reduce((sum, stage) => sum + stage.ms, 0)
          notes.push(...timing.info.flatMap((info) => (info.ms === undefined ? [`${info.name}=${info.desc ?? ""}`] : [])))
          return true
        }
        const answered = () => {
          if (!wait || wait.closed) return
          Busy.describe(wait, ["meridian answered", ...notes].join(" · "))
          if (ok && (!wait.cursor || wait.cursor.closed)) Busy.focus(wait, Busy.enter("llm.model", { parent: wait }))
        }
        return {
          sent: () => {
            // The SDK may resend within one attempt: what Meridian said about the earlier send is kept.
            layMeridian(wait)
            own = meridian = { sent: Date.now(), batches: [] }
            // Said of each request anew: a second attempt may have reached the model whole.
            delete ctx.assistantMessage.historyOmitted
            if (span) span.requestID = requestID
            Busy.describe(wait, "meridian")
          },
          received: (response) => {
            const echoed = response.headers.get("x-request-id")
            const id = echoed && MeridianTiming.REQUEST_ID.test(echoed) ? echoed : requestID
            if (span) span.requestID = id
            if (!ctx.assistantMessage.meridianRequestIDs?.includes(id))
              ctx.assistantMessage.meridianRequestIDs = [...(ctx.assistantMessage.meridianRequestIDs ?? []), id]
            ok = response.ok
            const omitted = ok && current() ? MeridianTiming.parseOmitted(response.headers.get(MeridianTiming.OMITTED_HEADER)) : undefined
            if (omitted) ctx.assistantMessage.historyOmitted = omitted
            const timing = MeridianTiming.parse(response.headers.get("server-timing"))
            if (!take(timing)) return
            // Flushed before the model was started: Meridian's own stages go on until its comment arrives.
            if (timing.info.some((info) => info.name === "meridian-info.flush" && info.desc === "before-upstream")) {
              Busy.describe(wait, ["meridian", ...notes].join(" · "))
              return
            }
            answered()
          },
          comment: (timing) => {
            if (take(timing)) answered()
          },
          omitted: (omitted) => {
            if (ok && current()) ctx.assistantMessage.historyOmitted = omitted
          },
        }
      }
      let aborted = false
      let abort: SessionAbort.Metadata | undefined
      const abandoned = new Map<PartID, SessionV1.TextPart | SessionV1.ReasoningPart>()
      const mutate = <A, E, R>(work: Effect.Effect<A, E, R>) => live.guard(ctx.sessionID, work)
      const toolPermit = (yield* Semaphore.make(1)).withPermit
      const mutateTool = <A, E, R>(work: Effect.Effect<A, E, R>) =>
        Effect.flatMap(HeldToolPermit, (held) =>
          held === toolPermit ? work : toolPermit(mutate(work.pipe(Effect.provideService(HeldToolPermit, toolPermit)))))
      const promotedTools = new Set<string>()
      const settledTools = new Set<string>()
      const earlyResults = new Map<string, EarlyToolResult>()
      const foreground = new Map<ToolCall["done"], ForegroundPublication>()
      let acceptingToolCalls = true
      const clock = yield* Clock.Clock
      // Input can end without the tool-call event that supplies its parsed arguments.
      const receiving = new Set<string>()
      let heardAt = 0
      // The limit watcher counts model events at entry and only input that is still arriving.
      const receivingAtLimit = new Set<string>()
      let limitHeardAt = 0
      let announcing = false
      const limitPassed = Latch.makeUnsafe(false)
      // What runs and what has ended, by the tools themselves: the stream may be behind, or stuck. Only of the calls the
      // provider runs does nobody but the stream know.
      const executing = new Set<string>()
      const followed = new Map<string, FollowedCall>()
      const callEnded = Latch.makeUnsafe(false)
      // The calls whose `tool-call` was handled.
      const announced = new Set<string>()
      // Whether an event of the stream is being handled. That can wait for a person who is asked for a permission, for
      // SQLite's writer or for a plugin, and none of it is the model's silence. All but the person have a limit of their own.
      let handling = false
      // From here on no call starts, and what has ended is stored without its announcement.
      let streamOver = false
      // The parts written once the stream is over. They go into one transaction with the step's completion: one wait for
      // SQLite's writer, which outlasts a Stop, and no part that gives up on it can leave the step without its completion,
      // or a finished call without its result.
      const closing = new Map<PartID, SessionV1.Part>()
      const close = (part: SessionV1.Part) => Effect.sync(() => void closing.set(part.id, part))
      const storeCall = (part: SessionV1.ToolPart) =>
        streamOver ? close(part).pipe(Effect.as(part)) : session.updatePart(part)
      const snapshotWork = (watched: readonly SnapshotWork<unknown>[] = []) => {
        const entries = [...watched, ...(pending.get(ctx.sessionID) ?? [])]
        if (ctx.snapshot) entries.push(ctx.snapshot)
        return [...new Set(
          entries.map((entry) => {
            let current = entry
            while (true) {
              const next = replacements.get(current)
              if (!next) return current
              current = next
            }
          }),
        )]
      }
      const snapshotFailed = (exit: Exit.Exit<unknown> | undefined) =>
        exit !== undefined && (Exit.isFailure(exit) || exit.value === "")
      const failedWork = (entry: SnapshotWork<unknown>) =>
        entry.publication.allowed && snapshotFailed(entry.fiber.pollUnsafe())
      const waitForSnapshots = (signal: AbortSignal): SnapshotWait => {
        // Completed work leaves the pending set. Keep this call's entries so
        // the timeout path can still see a failure from the work it raced.
        let watched: SnapshotWork<unknown>[] = []
        return {
          wait: Effect.gen(function* () {
            if (snapshotSkipped) return "skipped" as const
            watched = snapshotWork(watched)
            yield* Effect.forEach(
              watched,
              (entry) => awaitSnapshot(entry).pipe(
                Effect.flatMap((exit) =>
                  !snapshotSkipped && !replacements.has(entry) && entry.publication.allowed && snapshotFailed(exit)
                    ? Effect.fail(new SnapshotPreflightFailed())
                    : Effect.void,
                ),
              ),
              { concurrency: "unbounded", discard: true },
            )
          }),
          failed: () => snapshotWork(watched).some(failedWork),
          confirm: snapshotLock(
            Effect.sync(() => {
              const work = snapshotWork(watched)
              if (snapshotSkipped || work.some(({ publication }) => !publication.allowed)) return "skipped" as const
              if (work.some((entry) => failedWork(entry) || !entry.fiber.pollUnsafe())) return "retry" as const
              if (!signal.aborted && acceptingToolCalls) snapshotFailures.delete(ctx.sessionID)
            }),
          ),
        }
      }
      const skipSnapshot: NonNullable<Handle["skipSnapshot"]> = (signal, mark, attempt) =>
        snapshotLock(
          Effect.uninterruptible(Effect.gen(function* () {
            if (signal.aborted || !acceptingToolCalls) return false
            const failure = !snapshotSkipped && attempt.failed()
            if (!failure && !snapshotSkipped && attempt.retryIfRecovered) return "retry" as const
            if (failure) {
              const count = Math.min(SNAPSHOT_FAILURE_THRESHOLD, (snapshotFailures.get(ctx.sessionID) ?? 0) + 1)
              snapshotFailures.delete(ctx.sessionID)
              snapshotFailures.set(ctx.sessionID, count)
              if (snapshotFailures.size > MAX_SNAPSHOT_FAILURE_SESSIONS) {
                const oldest = snapshotFailures.keys().next()
                if (!oldest.done) snapshotFailures.delete(oldest.value)
              }
              if (count < SNAPSHOT_FAILURE_THRESHOLD) return yield* Effect.fail(new SnapshotPreflightFailed())
            }
            if (!(yield* mark)) return false
            if (signal.aborted || !acceptingToolCalls) {
              yield* attempt.unmark
              return false
            }
            if (snapshotSkipped) return true
            snapshotSkipped = true
            revoke(ctx.sessionID, [...(pending.get(ctx.sessionID) ?? [])])
            if (failure) {
              yield* session.updatePart({
                id: PartID.ascending(),
                messageID: ctx.assistantMessage.id,
                sessionID: ctx.sessionID,
                type: "text",
                synthetic: true,
                metadata: { opencode: { snapshotWarning: true } },
                text: "Snapshot warning: file undo is unavailable for this step because snapshot capture failed.",
              })
            }
            return true
          })),
        )
      const publishSnapshot = (publication: SnapshotPublication, part: SessionV1.Part) =>
        snapshotLock(
          Effect.suspend(() => publication.allowed ? session.updatePart(part).pipe(Effect.asVoid) : Effect.void),
        )
      const summarizeSnapshots = summary
        .summarize({ sessionID: ctx.sessionID, messageID: ctx.assistantMessage.parentID })
        .pipe(
          Effect.ignore,
          // Nothing waits for it, so it does not share the closing minute of a stopped run.
          Effect.provideService(DatabaseTransaction.Deadline, DatabaseTransaction.patient),
          Effect.forkIn(scope),
        )
      const clearRaw = () => {
        for (const call of Object.values(ctx.toolcalls)) {
          call.raw = ""
          call.pending = undefined
        }
      }
      const unregister = yield* live.register(
        ctx.sessionID,
        () => structuredClone([
          ...abandoned.values(),
          ...(ctx.currentText ? [ctx.currentText] : []),
          ...Object.values(ctx.reasoningMap),
          ...Object.values(ctx.toolcalls).flatMap((call) =>
            call.pending?.state.status === "pending"
              ? [{ ...call.pending, state: { ...call.pending.state, raw: call.raw } }]
              : [],
          ),
        ]),
        (event) => {
          if (!abandoned.size || !isRecord(event.data)) return
          switch (event.type) {
            case "message.part.updated":
              if (isRecord(event.data.part) && typeof event.data.part.id === "string") {
                abandoned.delete(PartID.make(event.data.part.id))
              }
              return
            case "message.part.removed":
              if (typeof event.data.partID === "string") abandoned.delete(PartID.make(event.data.partID))
              return
            case "message.removed":
              for (const [id, part] of abandoned) {
                if (part.messageID === event.data.messageID) abandoned.delete(id)
              }
              return
            case "session.deleted":
              abandoned.clear()
              return
          }
        },
      )

      const parse = (e: unknown) =>
        MessageV2.fromError(e, {
          providerID: input.model.providerID,
          aborted,
          abort,
        })

      const settleToolCall = Effect.fn("SessionProcessor.settleToolCall")(function* (toolCallID: string) {
        const done = ctx.toolcalls[toolCallID]?.done
        settledTools.add(toolCallID)
        delete ctx.toolcalls[toolCallID]
        if (done) {
          foreground.delete(done)
          yield* Deferred.succeed(done, undefined).pipe(Effect.ignore)
        }
      })

      const readToolCall = Effect.fn("SessionProcessor.readToolCall")(function* (toolCallID: string) {
        const call = ctx.toolcalls[toolCallID]
        if (!call) return undefined
        const part = closing.get(call.partID) ?? (yield* session.getPart({
          partID: call.partID,
          messageID: call.messageID,
          sessionID: call.sessionID,
        }))
        if (!part || part.type !== "tool") {
          yield* settleToolCall(toolCallID)
          return undefined
        }
        return { call, part }
      })

      const updateToolCall = Effect.fn("SessionProcessor.updateToolCall")(function* (
        toolCallID: string,
        update: (part: SessionV1.ToolPart) => SessionV1.ToolPart,
        tool?: string,
        attempt?: object,
      ) {
        const match = yield* readToolCall(toolCallID)
        if (attempt && attempt !== (match?.call.foregroundAttempt ?? streamAttempt)) {
          if (!match || !acceptingToolCalls || attempt !== streamAttempt || tool !== ShellID.ToolID) return
          if (match.part.state.status !== "pending" && match.part.state.status !== "running") return
          const replaced = match.call.done
          foreground.delete(replaced)
          promotedTools.delete(toolCallID)
          earlyResults.delete(toolCallID)
          early.delete(toolCallID)
          match.part = {
            ...match.part,
            tool,
            metadata: undefined,
            state: { status: "pending", input: {}, raw: "" },
          }
          match.call = {
            ...match.call,
            done: Deferred.makeUnsafe<void>(),
            foregroundAttempt: attempt,
            raw: "",
            pending: match.part,
          }
          ctx.toolcalls[toolCallID] = match.call
          yield* Deferred.succeed(replaced, undefined)
          yield* storeCall(match.part)
        }
        if (!match) {
          if (tool === undefined) return undefined
          return (yield* ensureToolCall({ id: toolCallID, name: tool }, update))?.part
        }
        const next = update(match.part)
        if (next === match.part) return match.part
        if (next.state.status !== "pending") {
          match.call.raw = ""
          match.call.pending = undefined
        }
        const part = yield* storeCall(next)
        ctx.toolcalls[toolCallID] = {
          ...match.call,
          partID: part.id,
          messageID: part.messageID,
          sessionID: part.sessionID,
          raw: part.state.status === "pending" ? match.call.raw : "",
          pending: part.state.status === "pending" ? part : undefined,
        }
        return part
      }, mutateTool)

      const completeToolCallNow = Effect.fnUntraced(function* (
        toolCallID: string,
        output: ToolOutput,
        publication?: ForegroundPublication,
      ) {
        const match = yield* readToolCall(toolCallID)
        if (!match) return
        if (publication && (publication.attempt !== match.call.foregroundAttempt || foreground.get(match.call.done) !== publication))
          return
        const state = match.part.state
        if (
          !publication &&
          (state.status === "pending" || state.status === "running") &&
          state.metadata?.engine !== undefined &&
          !promotedTools.has(toolCallID)
        ) {
          earlyResults.set(toolCallID, { type: "completed", output })
          return
        }
        if (state.status !== "pending" && state.status !== "running") return
        // Before tool-call delivery (or after ID reuse), the part may not yet describe this execution.
        const execution = publication ?? (state.status === "running"
          ? { input: state.input, startedAt: state.time.start }
          : undefined)
        if (!execution) return
        const engine = state.metadata?.engine
        const hostedToolSearchOutputId = match.part.tool === "tool_search" && match.part.metadata?.providerExecuted === true
          ? output.hostedToolSearchOutputId
          : undefined
        yield* storeCall({
          ...match.part,
          tool: publication ? ShellID.ToolID : match.part.tool,
          state: {
            status: "completed",
            input: execution.input,
            output: output.output,
            metadata: {
              ...output.metadata,
              ...(engine === undefined ? {} : { engine }),
              ...(hostedToolSearchOutputId === undefined ? {} : { hostedToolSearchOutputId }),
            },
            title: output.title,
            time: { start: execution.startedAt, end: Date.now() },
            attachments: output.attachments,
          },
        })
        yield* settleToolCall(toolCallID)
      })
      const completeToolCall = Effect.fn("SessionProcessor.completeToolCall")(
        (id: string, output: ToolOutput) => completeToolCallNow(id, output),
        mutateTool,
      )

      const foregroundResult: NonNullable<Handle["foregroundResult"]> = ({ callID, input, attempt }) => {
        let publication: ForegroundPublication | undefined
        let spawned = false
        let released = false
        return {
          spawned: () => {
            if (spawned || released) return
            spawned = true
            const call = ctx.toolcalls[callID]
            if (!call || !acceptingToolCalls || attempt !== (call.foregroundAttempt ?? streamAttempt) || foreground.has(call.done))
              return
            call.foregroundAttempt = attempt
            publication = { done: call.done, input, attempt, startedAt: Date.now(), result: Deferred.makeUnsafe() }
            foreground.set(call.done, publication)
          },
          release: () => {
            released = true
            if (publication) Deferred.doneUnsafe(publication.result, Effect.succeed(undefined))
          },
          stage: (output) => {
            if (released || !publication || foreground.get(publication.done) !== publication)
              return
            Deferred.doneUnsafe(publication.result, Effect.succeed(output))
          },
          completeUnclaimed: (output) =>
            mutateTool(
              Effect.suspend(() => {
                const call = ctx.toolcalls[callID]
                if (!call || attempt !== (call.foregroundAttempt ?? streamAttempt)) return Effect.void
                const owner = foreground.get(call.done)
                if (owner ? owner !== publication || !released : spawned) return Effect.void
                return completeToolCallNow(callID, output)
              }),
            ),
        }
      }

      /*
       * A call the paused session did not start keeps its full input as pending work. Settling it here keeps the
       * abort cleanup from marking it interrupted, so it survives an abort or a restart until unpause or discard. A person's
       * Stop settles it with its other marks.
       * The AI SDK merges tool results from their own stream, so an instant deferral can arrive before its call's
       * `tool-call` event; that event then finishes the deferral with the full input.
       */
      const early = new Map<string, ToolDeferral>()
      const deferToolCall = Effect.fn("SessionProcessor.deferToolCall")(function* (
        toolCallID: string,
        deferred: ToolDeferral,
      ) {
        const match = yield* readToolCall(toolCallID)
        if (match?.part.state.status !== "running") {
          early.set(toolCallID, deferred)
          return
        }
        yield* storeCall({
          ...match.part,
          state: { status: "pending", input: match.part.state.input, raw: "", metadata: { deferred } },
        })
        yield* settleToolCall(toolCallID)
      }, mutateTool)

      const failToolCall = Effect.fn("SessionProcessor.failToolCall")(function* (toolCallID: string, error: unknown) {
        const match = yield* readToolCall(toolCallID)
        if (!match) return false
        const state = match.part.state
        if (
          (state.status === "pending" || state.status === "running") &&
          state.metadata?.engine !== undefined &&
          !promotedTools.has(toolCallID)
        ) {
          earlyResults.set(toolCallID, { type: "error", error })
          return false
        }
        match.call.raw = ""
        match.call.pending = undefined
        if (state.status !== "running") return false
        yield* storeCall({
          ...match.part,
          state: {
            status: "error",
            input: state.input,
            error: errorMessage(error),
            // Keep metadata streamed while running so failures retain progress detail (e.g. execute's child calls).
            metadata: state.metadata,
            time: { start: state.time.start, end: Date.now() },
          },
        })
        if (error instanceof PermissionV1.RejectedError || error instanceof Question.RejectedError) {
          ctx.blocked = ctx.shouldBreak
          // A shutdown fails an open permission or question the same way, and nobody rejected anything.
          if (ctx.blocked && (yield* SessionAbort.Current)?.metadata?.cause !== "dispose") ctx.assistantMessage.ended = "reject"
        }
        yield* settleToolCall(toolCallID)
        return true
      }, mutateTool)

      const finishReasoning = Effect.fn("SessionProcessor.finishReasoning")(function* (reasoningID: string) {
        if (!(reasoningID in ctx.reasoningMap)) return
        // oxlint-disable-next-line no-self-assign -- reactivity trigger
        ctx.reasoningMap[reasoningID].text = ctx.reasoningMap[reasoningID].text
        ctx.reasoningMap[reasoningID].time = { ...ctx.reasoningMap[reasoningID].time, end: Date.now() }
        yield* session.updatePart(ctx.reasoningMap[reasoningID])
        delete ctx.reasoningMap[reasoningID]
      }, mutate)

      const ensureToolCall = Effect.fn("SessionProcessor.ensureToolCall")(function* (
        input: { id: string; name: string; providerExecuted?: boolean },
        initialize?: (part: SessionV1.ToolPart) => SessionV1.ToolPart,
      ) {
        if (settledTools.has(input.id)) return undefined
        const existing = yield* readToolCall(input.id)
        if (existing) {
          if (!input.providerExecuted || existing.part.metadata?.providerExecuted) return existing
          const part = yield* storeCall({
            ...existing.part,
            metadata: { ...existing.part.metadata, providerExecuted: true },
          })
          return { call: existing.call, part }
        }
        if (!acceptingToolCalls) return undefined
        const initial: SessionV1.ToolPart = {
          id: PartID.ascending(),
          messageID: ctx.assistantMessage.id,
          sessionID: ctx.assistantMessage.sessionID,
          type: "tool",
          tool: input.name,
          callID: input.id,
          state: { status: "pending", input: {}, raw: "" },
          metadata: input.providerExecuted ? { providerExecuted: true } : undefined,
        }
        const next = initialize ? initialize(initial) : initial
        if (initialize && next === initial) return undefined
        const part = yield* storeCall(next)
        ctx.toolcalls[input.id] = {
          done: yield* Deferred.make<void>(),
          partID: part.id,
          messageID: part.messageID,
          sessionID: part.sessionID,
          raw: "",
          pending: part.state.status === "pending" ? part : undefined,
        }
        return { call: ctx.toolcalls[input.id], part }
      })

      // The patch part ID is allocated when the step ends so the part keeps its place in the message even
      // though the patch itself is computed later.
      const recordPatch = (start: SnapshotWork<string | undefined>) => {
        const id = PartID.ascending()
        return (publication: SnapshotPublication, captured?: Snapshot.Patch) =>
          Effect.gen(function* () {
            const from = yield* hashOf(start)
            if (!from || !publication.allowed) return
            const patch = captured ?? (yield* snapshot.patch(from, ctx.sessionID))
            if (!patch.files.length) return
            yield* publishSnapshot(publication, {
              id,
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.sessionID,
              type: "patch",
              hash: patch.hash,
              files: patch.files,
            })
          })
      }

      const isFilePart = (value: unknown): value is SessionV1.FilePart => Schema.is(SessionV1.FilePart)(value)

      const publishText = Effect.fnUntraced(function* (text: string, metadata?: SessionV1.TextPart["metadata"]) {
        if (!ctx.currentText) return
        ctx.currentText.text += text
        if (text.trim()) acceptedNarrative = true
        if (metadata) ctx.currentText.metadata = metadata
        if (boundary && !text) return
        yield* session.updatePartDelta({
          sessionID: ctx.currentText.sessionID,
          messageID: ctx.currentText.messageID,
          partID: ctx.currentText.id,
          field: "text",
          delta: text,
        })
      }, mutate)

      const finishText = Effect.fn("SessionProcessor.finishText")(function* (metadata?: SessionV1.TextPart["metadata"]) {
        if (!ctx.currentText) return
        if (boundary) {
          const suffix = boundary.finish()
          if (suffix) yield* publishText(suffix)
          if (ctx.assistantMessage.summary && !acceptedNarrative) {
            throw new Error("Compaction produced no accepted narrative")
          }
        }
        completingText = !draft
        const written = ctx.currentText.text
        const text = draft ? written : (
          yield* plugin.trigger(
            "experimental.text.complete",
            {
              sessionID: ctx.sessionID,
              messageID: ctx.assistantMessage.id,
              partID: ctx.currentText.id,
            },
            { text: written },
          ).pipe(
            Effect.timeoutOrElse({
              duration: TEXT_HOOK_LIMIT_MS,
              orElse: () =>
                Effect.logWarning("a plugin did not finish with a text in time; it stays as the model wrote it", {
                  "session.id": ctx.sessionID,
                  messageID: ctx.assistantMessage.id,
                }).pipe(Effect.as({ text: written })),
            }),
          )
        ).text
        completingText = false
        yield* mutate(
          Effect.gen(function* () {
            if (!ctx.currentText) return
            ctx.currentText.text = text
            const end = Date.now()
            ctx.currentText.time = { start: ctx.currentText.time?.start ?? end, end }
            if (metadata) ctx.currentText.metadata = metadata
            yield* session.updatePart(ctx.currentText)
            ctx.currentText = undefined
          }),
        )
      })

      const finishStoppedText = Effect.fn("SessionProcessor.finishStoppedText")(function* (sequenceIndex: number) {
        const localStop = { reason: "stop-sequence", sequenceIndex, finalUsage: "unavailable" }
        yield* mutate(
          Effect.sync(() => {
            if (ctx.currentText) ctx.currentText.metadata = { ...ctx.currentText.metadata, localStop }
          }),
        )
        yield* Effect.logInfo("local stream stop", {
          sessionID: ctx.sessionID,
          messageID: ctx.assistantMessage.id,
          ...localStop,
        })
        yield* finishText()
        if (!draft) ctx.assistantMessage.finish = "stop"
      })

      const toolResultOutput = (
        value: Extract<StreamEvent, { type: "tool-result" }>,
      ): { title: string; metadata: Record<string, any>; output: string; attachments?: SessionV1.FilePart[] } => {
        if (isRecord(value.result.value) && typeof value.result.value.output === "string") {
          return {
            title: typeof value.result.value.title === "string" ? value.result.value.title : value.name,
            metadata: isRecord(value.result.value.metadata) ? value.result.value.metadata : {},
            output: value.result.value.output,
            attachments: Array.isArray(value.result.value.attachments)
              ? value.result.value.attachments.filter(isFilePart)
              : undefined,
          }
        }
        return {
          title: value.name,
          metadata: value.result.type === "json" && isRecord(value.result.value) ? value.result.value : {},
          output:
            typeof value.result.value === "string" ? value.result.value : (JSON.stringify(value.result.value) ?? ""),
        }
      }

      /** Unlike the other events, the end of a call asks nobody and cannot fail, so the clean-up can store one too. */
      const handleCallEnd = Effect.fnUntraced(function* (value: CallEnd) {
        callEnded.openUnsafe()
        executing.delete(value.id)
        if (value.type === "tool-error") {
          yield* failToolCall(value.id, value.error ?? new Error(value.message))
          return
        }
        if (value.result.type === "error") {
          yield* failToolCall(value.id, value.result.value)
          return
        }
        const rawOutput = toolResultOutput(value)
        const deferred = SessionPause.deferredOf(rawOutput.metadata)
        if (deferred) {
          yield* deferToolCall(value.id, deferred)
          return
        }
        const normalized = yield* Effect.forEach(rawOutput.attachments ?? [], (attachment) =>
          attachment.mime.startsWith("image/")
            ? image.normalize(attachment).pipe(
                Effect.catchIf(
                  (error) => error instanceof Image.ResizerUnavailableError,
                  () => Effect.succeed(attachment),
                ),
                Effect.exit,
              )
            : Effect.succeed(Exit.succeed<SessionV1.FilePart>(attachment)),
        )
        const omitted = normalized.filter(Exit.isFailure).length
        const attachments = normalized.filter(Exit.isSuccess).map((item) => item.value)
        const itemId = value.name === "tool_search" ? value.providerMetadata?.openai?.itemId : undefined
        const output = {
          ...rawOutput,
          hostedToolSearchOutputId: typeof itemId === "string" && itemId !== value.id ? itemId : undefined,
          output:
            omitted === 0
              ? rawOutput.output
              : `${rawOutput.output}\n\n[${omitted} image${omitted === 1 ? "" : "s"} omitted: could not be resized below the image size limit.]`,
          attachments: attachments.length ? attachments : undefined,
        }
        yield* completeToolCall(value.id, output)
      })

      const handleEvent = Effect.fnUntraced(function* (value: StreamEvent) {
        if (value.type !== "step-start" && value.type !== "provider-error") hasEffects = true
        if (value.type !== "tool-result" && value.type !== "tool-error") limitHeardAt = yield* Clock.currentTimeMillis
        switch (value.type) {
          case "reasoning-start":
            setPhase("llm.reasoning")
            yield* mutate(
              Effect.gen(function* () {
                if (value.id in ctx.reasoningMap) return
                ctx.reasoningMap[value.id] = {
                  id: PartID.ascending(),
                  messageID: ctx.assistantMessage.id,
                  sessionID: ctx.assistantMessage.sessionID,
                  type: "reasoning",
                  text: "",
                  time: { start: Date.now() },
                  metadata: value.providerMetadata,
                }
                yield* session.updatePart(ctx.reasoningMap[value.id])
              }),
            )
            return

          case "reasoning-delta":
            yield* mutate(
              Effect.gen(function* () {
                // Match dev: silently drop orphan deltas (no preceding reasoning-start).
                if (!(value.id in ctx.reasoningMap)) return
                ctx.reasoningMap[value.id].text += value.text
                if (value.providerMetadata) ctx.reasoningMap[value.id].metadata = value.providerMetadata
                yield* session.updatePartDelta({
                  sessionID: ctx.reasoningMap[value.id].sessionID,
                  messageID: ctx.reasoningMap[value.id].messageID,
                  partID: ctx.reasoningMap[value.id].id,
                  field: "text",
                  delta: value.text,
                })
              }),
            )
            return

          case "reasoning-end":
            yield* mutate(
              Effect.gen(function* () {
                if (value.providerMetadata && value.id in ctx.reasoningMap) {
                  ctx.reasoningMap[value.id].metadata = value.providerMetadata
                }
                yield* finishReasoning(value.id)
              }),
            )
            return

          case "tool-input-start":
            setPhase("llm.tool-input", value.name)
            if (ctx.assistantMessage.summary) {
              throw new Error(`Tool call not allowed while generating summary: ${value.name}`)
            }
            yield* mutateTool(ensureToolCall(value))
            receiving.add(value.id)
            receivingAtLimit.add(value.id)
            return

          case "tool-input-delta":
            yield* mutateTool(
              Effect.gen(function* () {
                const match = yield* ensureToolCall(value)
                if (match?.part.state.status !== "pending") return
                match.call.raw += value.text
                live.raw(match.part, value.text)
              }),
            )
            return

          case "tool-input-end": {
            setPhase(undefined)
            receivingAtLimit.delete(value.id)
            yield* mutateTool(ensureToolCall(value))
            return
          }

          case "tool-call": {
            receiving.delete(value.id)
            receivingAtLimit.delete(value.id)
            if (value.providerExecuted) executing.add(value.id)
            if (ctx.assistantMessage.summary) {
              throw new Error(`Tool call not allowed while generating summary: ${value.name}`)
            }
            if (value.providerExecuted) hostedCalled = true
            const attempt = value.name === ShellID.ToolID && !value.providerExecuted ? streamAttempt : undefined
            if (!attempt && promotedTools.has(value.id)) return
            if (value.providerExecuted) yield* mutateTool(ensureToolCall(value))
            const input = isRecord(value.input) ? value.input : { value: value.input }
            let promoted = false
            const call = yield* updateToolCall(
              value.id,
              (match) => {
                if (promotedTools.has(value.id)) return match
                if (match.state.status !== "pending" && match.state.status !== "running") return match
                promotedTools.add(value.id)
                promoted = true
                return {
                  ...match,
                  tool: value.name,
                  state:
                    match.state.status === "running"
                      ? { ...match.state, input }
                      : { status: "running", input, metadata: match.state.metadata, time: { start: Date.now() } },
                  metadata:
                    value.providerExecuted || match.metadata?.providerExecuted
                      ? { ...match.metadata, ...value.providerMetadata, providerExecuted: true }
                      : value.providerMetadata ?? match.metadata,
                }
              },
              value.name,
              attempt,
            )
            // The provider has already run its own tools (e.g. OpenAI's hosted tool_search) by the time we
            // see the call, so a doom_loop ask can neither stop nor change them; it would only block the turn.
            if (!promoted || !call || call.metadata?.providerExecuted) return
            const result = earlyResults.get(value.id)
            switch (result?.type) {
              case "completed":
                earlyResults.delete(value.id)
                yield* completeToolCall(value.id, result.output)
                return
              case "error":
                earlyResults.delete(value.id)
                yield* failToolCall(value.id, result.error)
                return
              case undefined:
                break
            }
            const deferred = early.get(value.id)
            if (deferred) {
              early.delete(value.id)
              yield* deferToolCall(value.id, deferred)
              return
            }

            const parts = yield* MessageV2.parts(ctx.assistantMessage.id).pipe(
              Effect.provideService(Database.Service, database),
            )
            const recentParts = parts
              .filter(
                (part) => !(part.type === "text" && part.synthetic && part.metadata?.opencode?.snapshotWarning === true),
              )
              .slice(-DOOM_LOOP_THRESHOLD)

            if (
              recentParts.length !== DOOM_LOOP_THRESHOLD ||
              !recentParts.every(
                (part) =>
                  part.type === "tool" &&
                  part.tool === value.name &&
                  part.state.status !== "pending" &&
                  JSON.stringify(part.state.input) === JSON.stringify(input),
              )
            ) {
              return
            }

            const agent = yield* agents.get(ctx.assistantMessage.agent)
            // This ask runs inside the stream, so any failure escaping it ends the turn. A deferral instead
            // fails only the repeated call, and the model reads the feedback as that call's error.
            yield* permission
              .ask({
                permission: "doom_loop",
                patterns: [value.name],
                sessionID: ctx.assistantMessage.sessionID,
                metadata: { tool: value.name, input },
                always: [value.name],
                ruleset: agent.permission,
              })
              .pipe(
                Effect.catchIf(
                  (error) => error instanceof PermissionV1.DeferredError,
                  (error) => failToolCall(value.id, error),
                ),
              )
            return
          }

          case "tool-result":
          case "tool-error":
            yield* handleCallEnd(value)
            return

          case "provider-error":
            throw new Error(value.message)

          case "step-start": {
            const prior = ctx.snapshot
            const part = {
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.sessionID,
              type: "step-start",
            } satisfies SessionV1.StepStartPart
            const ready = prior?.fiber.pollUnsafe()
            if (ready && Exit.isSuccess(ready) && ready.value) {
              const hash = ready.value
              yield* snapshotLock(
                Effect.suspend(() =>
                  session.updatePart(snapshotSkipped || !prior?.publication.allowed ? part : { ...part, snapshot: hash }),
                ),
              )
              return
            }
            // The snapshot is still running: write the part now and fill in its hash once the snapshot is
            // done. Without a usable hash, take a new snapshot as the synchronous handler did.
            yield* session.updatePart(part)
            ctx.snapshot = yield* background(
              ctx.sessionID,
              { ...publish, ...(prior && { replaces: prior }) },
              (publication) => Effect.gen(function* () {
                const previous = prior ? yield* hashOf(prior) : undefined
                if (!publication.allowed) return
                const hash = previous || (yield* snapshot.track(ctx.sessionID))
                if (hash) yield* publishSnapshot(publication, { ...part, snapshot: hash })
                return hash
              }),
            )
            return
          }

          case "step-finish": {
            setPhase(undefined)
            yield* Effect.forEach(Object.keys(ctx.reasoningMap), finishReasoning)
            // Anthropic reports thinking blocks it removed before the model saw the
            // prompt. Prefix mismatches mean opencode changed history behind a signed
            // block; log them so the churn can be tracked down.
            const dropped = isRecord(value.providerMetadata?.anthropic)
              ? value.providerMetadata.anthropic.inputTransformations
              : undefined
            if (Array.isArray(dropped) && dropped.length > 0) {
              yield* Effect.logWarning("thinking blocks dropped by provider", {
                sessionID: ctx.sessionID,
                messageID: ctx.assistantMessage.id,
                model: ctx.model.id,
                transformations: JSON.stringify(dropped),
              })
            }
            const usage = Session.getUsage({
              model: ctx.model,
              usage: value.usage ?? new Usage({}),
              metadata: value.providerMetadata,
            })
            if (!draft) ctx.assistantMessage.finish = value.reason
            ctx.assistantMessage.cost += usage.cost
            ctx.assistantMessage.tokens = usage.tokens
            ctx.assistantMessage.effectiveModelID = usage.effectiveModelID
            const finish = {
              id: PartID.ascending(),
              reason: value.reason,
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "step-finish",
              tokens: usage.tokens,
              cost: usage.cost,
              ...(usage.effectiveModelID && { effectiveModelID: usage.effectiveModelID }),
            } satisfies SessionV1.StepFinishPart
            yield* session.updatePart(finish)
            yield* session.updateMessage(storedMessage())
            const start = ctx.snapshot
            ctx.snapshot = undefined
            const patch = start ? recordPatch(start) : undefined
            // The "after" snapshot and the patch run off the critical path. The next step's write-capable
            // tools wait for them, and the summary is computed only once both hashes are recorded.
            yield* background(
              ctx.sessionID,
              publish,
              (publication) => Effect.gen(function* () {
                const from = start ? yield* hashOf(start) : undefined
                if (!publication.allowed) return
                const end = from ? yield* snapshot.stepEnd(from, ctx.sessionID) : undefined
                const completed = from ? (end ? end.hash : end) : yield* snapshot.track(ctx.sessionID)
                if (completed) yield* publishSnapshot(publication, { ...finish, snapshot: completed })
                if (!publication.allowed) return
                if (patch) yield* patch(publication, end ? end.patch : undefined)
                if (!publication.allowed) return
                yield* summarizeSnapshots
                return completed
              }),
            )
            if (
              !ctx.assistantMessage.summary &&
              isOverflow({ cfg: yield* config.get(), tokens: usage.tokens, model: ctx.model })
            ) {
              ctx.needsCompaction = true
            }
            return
          }

          case "text-start":
            setPhase("llm.text")
            yield* mutate(
              Effect.gen(function* () {
                boundary = stopSequences && textStop(stopSequences)
                ctx.currentText = {
                  id: PartID.ascending(),
                  messageID: ctx.assistantMessage.id,
                  sessionID: ctx.assistantMessage.sessionID,
                  type: "text",
                  text: "",
                  time: { start: Date.now() },
                  metadata: value.providerMetadata,
                }
                yield* session.updatePart(ctx.currentText)
              }),
            )
            return

          case "text-delta": {
            if (!ctx.currentText) return
            const delta = boundary?.push(value.text)
            yield* publishText(delta ? delta.text : value.text, value.providerMetadata)
            stopped = delta?.stop
            return
          }

          case "text-end":
            yield* finishText(value.providerMetadata)
            return

          case "finish":
            return
        }
      })

      const cleanup = Effect.fn("SessionProcessor.cleanup")(function* () {
        if (ctx.snapshot) {
          yield* background(ctx.sessionID, publish, recordPatch(ctx.snapshot))
          ctx.snapshot = undefined
        }

        yield* mutateTool(
          Effect.gen(function* () {
            streamOver = true
            acceptingToolCalls = false
            clearRaw()
            if (ctx.currentText) {
              const end = Date.now()
              ctx.currentText.time = { start: ctx.currentText.time?.start ?? end, end }
              yield* close(ctx.currentText)
              ctx.currentText = undefined
            }

            for (const part of Object.values(ctx.reasoningMap)) {
              const end = Date.now()
              yield* close({
                ...part,
                time: { start: part.time.start ?? end, end },
              })
            }
            ctx.reasoningMap = {}
          }),
        )

        yield* Effect.forEach(
          Object.entries(ctx.toolcalls),
          Effect.fnUntraced(function* ([toolCallID, call]) {
            const done = Deferred.await(call.done)
            const settled = done.pipe(Effect.as(undefined))
            const fallback = settled.pipe(Effect.timeout("250 millis"), Effect.orElseSucceed(() => undefined))
            const owner = foreground.get(call.done)
            const wait = owner && owner.attempt === call.foregroundAttempt
              ? Effect.raceFirst(
                  settled,
                  Deferred.await(owner.result).pipe(
                    Effect.flatMap((output) => output === undefined ? fallback : Effect.succeed(output)),
                  ),
                ).pipe(
                  Effect.timeout(FOREGROUND_RESULT_LIMIT_MS),
                  Effect.orElseSucceed(() => undefined),
                )
              : fallback
            const output = yield* wait
            yield* mutateTool(
              Effect.gen(function* () {
                if (ctx.toolcalls[toolCallID]?.done !== call.done) return
                if (output && owner && foreground.get(call.done) === owner) {
                  yield* completeToolCallNow(toolCallID, output, owner)
                  return
                }
                // It can have ended by itself during that wait, which nothing but its record tells once the stream is over.
                if (followed.get(toolCallID)?.end) yield* storeEnd(toolCallID)
                const match = yield* readToolCall(toolCallID)
                if (!match) return
                const { part } = match
                if (part.state.status !== "pending" && part.state.status !== "running") return
                const end = Date.now()
                const metadata = isRecord(part.state.metadata) ? part.state.metadata : {}
                const started = part.state.status === "running" ||
                  (isRecord(metadata.engine) && metadata.engine.phase === "running")
                yield* close({
                  ...part,
                  state: {
                    ...part.state,
                    status: "error",
                    // OMO tells a stop by the user from `interrupted: true` below, not from this text (its
                    // prompt-message-state.ts); keep that mark on every call stopped this way.
                    error: started ? yield* MessageV2.interruptedCall(part) : "Tool execution aborted",
                    metadata: {
                      ...metadata,
                      interrupted: true,
                      ...(!started && receiving.has(toolCallID) && !followed.has(toolCallID) && { incomplete: true }),
                    },
                    time: { start: part.state.status === "running" ? part.state.time.start : end, end },
                  },
                })
                yield* settleToolCall(toolCallID)
              }),
            )
          }),
          { concurrency: "unbounded", discard: true },
        )
        yield* mutateTool(
          Effect.sync(() => {
            ctx.toolcalls = {}
            foreground.clear()
          }),
        )
        ctx.assistantMessage.time.completed = Math.max(Date.now(), ctx.assistantMessage.time.created)
        yield* recordCompletion(
          mutate(
            DatabaseTransaction.boundedBatch(
              database.db,
              Effect.forEach([...closing.values()], session.updatePart, { discard: true }).pipe(
                Effect.andThen(session.updateMessage(storedMessage())),
              ),
            ),
          ).pipe(Effect.catchTag("SqlError", Effect.die), Effect.withSpan("SessionProcessor.closeStep")),
          ctx.sessionID,
          ctx.assistantMessage.id,
          abort?.cause === "cancel",
        )
        if (snapshotSkipped) yield* summarizeSnapshots
      })

      const failStep = Effect.fnUntraced(function* (error: NonNullable<SessionV1.Assistant["error"]>, replacement: boolean) {
        ctx.assistantMessage.error = error
        // Another try at the summary can follow. The compaction announces the failure once none does.
        if (ctx.assistantMessage.summary && !aborted) return
        if (!replacement) yield* events.publish(Session.Event.Error, { sessionID: ctx.sessionID, error })
        yield* status.set(ctx.sessionID, { type: "idle" })
      })

      const halt = Effect.fn("SessionProcessor.halt")(function* (e: unknown, replacement: boolean) {
        yield* mutateTool(Effect.sync(clearRaw))
        if (e instanceof MeridianRouting.DispatchBlocked) {
          dispatchBlocked = true
          return
        }
        const sqlite = TransactionDiagnostic.get(e)
        yield* Effect.logError("process", {
          "session.id": input.sessionID,
          messageID: input.assistantMessage.id,
          error: errorMessage(e),
          stack: e instanceof Error ? e.stack : undefined,
          ...(sqlite ? { sqlite } : {}),
        })
        const error = parse(e)
        // A hosted-only result cannot be replayed automatically, including after a compaction.
        if (hostedCalled && !toolCalled) {
          ctx.needsCompaction = false
          return yield* failStep(error, replacement)
        }
        if (!replacement && SessionV1.ContextOverflowError.isInstance(error)) {
          if ((yield* config.get()).compaction?.auto === false && !ctx.assistantMessage.summary) {
            ctx.assistantMessage.error = error
            ctx.assistantMessage.finish = "error"
            yield* events.publish(Session.Event.Error, { sessionID: ctx.sessionID, error })
            yield* status.set(ctx.sessionID, { type: "idle" })
            return
          }
          ctx.needsCompaction = true
          overflow = [error.data.message, error.data.responseBody].filter(Boolean).join("\n")
          // A summary is asked for again in a smaller request. If that fails too, the compaction says so.
          if (!ctx.assistantMessage.summary)
            yield* events.publish(Session.Event.Error, { sessionID: ctx.sessionID, error })
          return
        }
        // A compaction's summary is not a step to run again later, so its refusal fails it as before.
        const refusal = ctx.assistantMessage.summary ? undefined : e instanceof MeridianRouting.TierEmpty ? {
          code: "loaner_tier_unavailable" as const,
          message: e.message,
          api_error: { name: error.name, statusCode: e.statusCode },
        } : MeridianRouting.loanerTier(input.model.providerID) ? undefined : SessionPause.refusal(error)
        const attempt = failures + attempts
        const retry = toolCalled && (!singleDispatch || goesOnAfterTool) && !refusal
          ? SessionRetry.next({ attempt, cause: e, provider: input.model.providerID, parse })
          : undefined
        // Only what is worth a retry at all: anything else would fail there too, or is an answer.
        const away = !refusal && !retry && elsewhere && !hasEffects &&
          SessionRetry.next({ attempt: 1, cause: e, provider: input.model.providerID, parse }) !== undefined
        // A request on another route that is too large there is for the switch to undo.
        const taken = !refusal && !retry && !away && !ctx.assistantMessage.summary && !ctx.blocked &&
          !SessionV1.AbortedError.isInstance(error) && !SessionV1.ContextOverflowError.isInstance(error) &&
          input.takeFailure !== undefined && (yield* input.takeFailure({ error, toolCalled }))
        if (toolCalled && (retry || refusal || taken)) {
          ctx.assistantMessage.finish = "tool-calls"
          // A rejected permission ends the turn, whatever became of the stream.
          if (ctx.blocked) return
          yield* session.updatePart({
            ...SessionRetry.stored({ attempt, error, message: errorMessage(e) }),
            id: PartID.ascending(),
            messageID: ctx.assistantMessage.id,
            sessionID: ctx.sessionID,
            time: { created: Date.now() },
          })
        }
        if (refusal) {
          ctx.refusal = refusal
          if (attempts === 1) {
            routeRefusal = MeridianRouting.refusalOf(e)
            tierRefusedBeforeInference = e instanceof MeridianRouting.TierEmpty
          }
          return
        }
        if (retry) {
          ctx.retry = retry
          return
        }
        if (away) {
          unavailable = true
          return
        }
        if (taken) {
          ctx.taken = true
          // Dropped once the caller has stored what becomes of it. Until then it must not read as a step that ended whole.
          if (!toolCalled) ctx.assistantMessage.finish = undefined
          return
        }
        yield* failStep(error, replacement)
      })

      /** Follows a call from the start of its tool to its end. */
      const follow = (tool: string, input: unknown, { toolCallId: id, abortSignal }: ToolExecutionOptions, work: unknown) => {
        const call: FollowedCall = { tool, input: isRecord(input) ? input : { value: input } }
        executing.add(id)
        followed.set(id, call)
        // The event is checked while it is built, and what a tool returns or throws can fail that. The call is over all the same.
        const end = (read: () => Pick<NonNullable<FollowedCall["end"]>, "event" | "late">) => {
          executing.delete(id)
          const at = clock.currentTimeMillisUnsafe()
          try {
            call.end = { ...read(), at }
          } catch (cause) {
            const error = new Error(UNREADABLE_END, { cause })
            call.end = { event: LLMEvent.toolError({ id, name: tool, message: error.message, error }), at, late: false }
          }
          if (call.end.late) limitPassed.openUnsafe()
          heardAt = clock.currentTimeMillisUnsafe()
          callEnded.openUnsafe()
        }
        void Promise.resolve(work).then(
          (value) => end(() => ({
            event: LLMEvent.toolResult({ id, name: tool, result: ToolResultValue.make(value) }),
            late: stoppedAtLimit(tool, value),
          })),
          (error) => {
            const late = endedByLimit(error)
            // Stopped halfway: the clean-up says so, and that it may have run.
            if (abortSignal?.aborted && !late) return void executing.delete(id)
            end(() => ({ event: LLMEvent.toolError({ id, name: tool, message: errorMessage(error), error }), late }))
          },
        )
      }

      /**
       * Stores how a call ended, unless the stream has brought that already. What it still brings of it is ignored. While
       * the stream lives, that waits for the call's announcement, which gives it its place and checks it. Once the stream is
       * over, a call without an end gets its place and its input too, and the clean-up closes it.
       */
      const storeEnd = Effect.fnUntraced(function* (id: string) {
        const call = followed.get(id)
        if (!call || settledTools.has(id) || !(streamOver || (call.end && announced.has(id)))) return
        const match = yield* ensureToolCall({ id, name: call.tool })
        if (!match) return
        const { part } = match
        // What its announcement would have done. The tool itself may have reported progress before.
        if (!promotedTools.has(id) && (part.state.status === "pending" || part.state.status === "running")) {
          // One that still waited for its snapshot has not run, and must not read as if it might have.
          const waited = !call.end && part.state.status === "pending" && part.state.metadata?.engine?.phase === "waiting-for-snapshot"
          yield* storeCall({
            ...part,
            tool: call.tool,
            state: waited
              ? { ...part.state, input: call.input }
              : {
                  status: "running",
                  input: call.input,
                  metadata: part.state.metadata,
                  time: part.state.status === "running" ? part.state.time : { start: Date.now() },
                },
          })
        }
        promotedTools.add(id)
        if (call.end) yield* handleCallEnd(call.end.event)
      }, mutateTool)

      const storeOverdue = Effect.suspend(() =>
        Effect.forEach([...followed].filter(([, { end }]) => end?.late), ([id]) => storeEnd(id), { discard: true }))

      const handleStreamed = Effect.fnUntraced(function* (event: StreamEvent) {
        handling = true
        if (event.type === "tool-call") announcing = true
        yield* handleEvent(event)
        if (event.type === "tool-call") {
          announcing = false
          announced.add(event.id)
          yield* storeOverdue
        }
        handling = false
        // Only now is the next event asked for.
        heardAt = clock.currentTimeMillisUnsafe()
      })

      const stalledAfterLimit = limitPassed.await.pipe(
        Effect.andThen(
          Effect.gen(function* () {
            while (true) {
              yield* storeOverdue
              const now = yield* Clock.currentTimeMillis
              const waiting = [...followed].flatMap(([id, { end }]) => (end && !settledTools.has(id) ? [end.at] : []))
              const silent =
                (receivingAtLimit.size > 0 && now - limitHeardAt >= STALLED_STREAM_MS) ||
                (waiting.length > 0 && now - Math.max(limitHeardAt, ...waiting) >= STALLED_STREAM_MS)
              if (silent && executing.size === 0 && !announcing) {
                streamOver = true
                return
              }
              yield* Effect.sleep("1 second")
            }
          }),
        ),
      )

      /**
       * Whichever way the stream ended, takes up the ends it did not bring: a call that has run must not read as cut off, and
       * a retry has to know of it. The SDK delivers them all before it closes a stream that ends well, but not when it
       * fails or is interrupted. Calls it never announced get their place now, behind all others and in the order they
       * started. One that still runs, or that the end of the stream stopped, gets its input here, and the clean-up closes it.
       * All of that is written with the step's completion.
       */
      const storeEnds = Effect.suspend(() => {
        streamOver = true
        return Effect.forEach([...followed.keys()], storeEnd, { discard: true })
      })

      const process = Effect.fn("SessionProcessor.process")(function* (
        streamInput: LLM.StreamInput,
        options?: ProcessOptions,
      ) {
        yield* Effect.logInfo("process", {
          "session.id": input.sessionID,
          messageID: input.assistantMessage.id,
        })
        draft = options?.draft === true
        elsewhere = options?.elsewhere === true
        away = options?.away === true
        unavailable = false
        deferCompletion = options?.deferCompletion === true
        overflow = undefined
        ctx.needsCompaction = false
        ctx.refusal = undefined
        ctx.retry = undefined
        ctx.taken = false
        routeRefusal = undefined
        tierRefusedBeforeInference = false
        hasEffects = false
        toolCalled = false
        hostedCalled = false
        // A compaction sends all its requests with one processor and removes from the message what a refused one left.
        // Nothing of that may be written again.
        closing.clear()
        dispatchBlocked = false
        attempts = 0
        singleDispatch = !!streamInput.beforeDispatch && streamInput.retries === 0
        goesOnAfterTool = options?.goesOnAfterTool === true
        const replacement = singleDispatch && !streamInput.preferredReturn
        ctx.shouldBreak = (yield* config.get()).experimental?.continue_loop_on_deny !== true
        const tools = Object.fromEntries(Object.entries(streamInput.tools).map(([name, tool]) => {
          const observed = { ...tool }
          const execute = tool.execute
          if (execute)
            observed.execute = observeTool(function (this: unknown, ...args: Parameters<typeof execute>) {
              if (streamOver) throw new DOMException("The step was over before this call started", "AbortError")
              toolCalled = true
              const work = Busy.within("tool.run", { parent: request, session: ctx.sessionID, detail: name }, () =>
                execute.apply(this, args),
              )
              follow(name, args[0], args[1], work)
              return work
            })
          if (tool.onInputStart) observed.onInputStart = observeTool(tool.onInputStart)
          if (tool.onInputDelta) observed.onInputDelta = observeTool(tool.onInputDelta)
          if (tool.onInputAvailable) observed.onInputAvailable = observeTool(tool.onInputAvailable)
          return [name, observed]
        }))

        const interrupted = Effect.gen(function* () {
          aborted = true
          abort = yield* SessionAbort.metadata
          const dropped = abort?.cause !== "cancel" && options?.dropped ? yield* options.dropped : false
          if (!ctx.assistantMessage.error && !dropped) {
            yield* halt(new DOMException("Aborted", "AbortError"), replacement)
            if (ctx.assistantMessage.error) ctx.assistantMessage.ended ??= yield* SessionAbort.endedBy
          }
        })

        return yield* Effect.gen(function* () {
          const outer = yield* Busy.here
          yield* Effect.gen(function* () {
            attempts++
            Busy.exit(retryWait)
            request = yield* Busy.Current
            meridian = undefined
            setPhase("llm.wait")
            const requestID = crypto.randomUUID()
            const ignored: string[] = []
            yield* Effect.acquireRelease(
              Effect.sync(() => ({ wait: phase, unwatch: MeridianTiming.watch(requestID, observeMeridian(request, phase, requestID, ignored)) })),
              (watched) => Effect.sync(() => {
                watched.unwatch()
                layMeridian(watched.wait)
              }).pipe(
                Effect.andThen(() => ignored.length
                  ? Effect.logWarning("ignored Server-Timing entries", { requestID, entries: ignored.join(", ") })
                  : Effect.void),
              ),
            )
            const attempt = {}
            yield* mutateTool(
              Effect.sync(() => {
                streamAttempt = attempt
                if (ctx.currentText && ctx.currentText.time?.end === undefined) {
                  abandoned.set(ctx.currentText.id, ctx.currentText)
                }
                for (const part of Object.values(ctx.reasoningMap)) {
                  if (part.time.end === undefined) abandoned.set(part.id, part)
                }
                ctx.currentText = undefined
                ctx.reasoningMap = {}
              }),
            )
            stopped = undefined
            streamOver = false
            // No attempt follows one that ran a call. A compaction's next request can follow one that broke off in a call.
            executing.clear()
            handling = false
            // An interrupted announcement belongs to the previous stream; it must not keep this attempt's limit watcher waiting.
            announcing = false
            callEnded.closeUnsafe()
            acceptedNarrative = false
            if (deferCompletion) delete ctx.assistantMessage.finish
            yield* status.set(ctx.sessionID, { type: "busy" })
            const bash = tools[ShellID.ToolID]
            const execute = bash?.execute
            let longRunningHostedWorkPossible = true
            const stream = llm.stream({
              ...streamInput,
              requestID,
              onDispatch: (possible) => {
                if (streamAttempt !== attempt || streamOver) return
                longRunningHostedWorkPossible = possible
                heardAt = clock.currentTimeMillisUnsafe()
                callEnded.closeUnsafe()
              },
              tools: execute
                ? {
                    ...tools,
                    [ShellID.ToolID]: {
                      ...bash,
                      execute: (...[args, options]: Parameters<typeof execute>) => {
                        const dispatch = { ...options, [FOREGROUND_ATTEMPT]: attempt }
                        return execute(args, dispatch)
                      },
                    },
                  }
                : tools,
            })

            if (!stopSequences) {
              // Keepalives can mask semantic silence from chunkTimeout. Responses can hide a hosted call until it ends,
              // so the current send must also have ruled out long-running provider work before silence can end the step.
              const stalledStream = Effect.gen(function* () {
                while (true) {
                  yield* callEnded.await
                  const silent = clock.currentTimeMillisUnsafe() - heardAt >= STALLED_STREAM_MS
                  if (!longRunningHostedWorkPossible && silent && executing.size === 0 && !handling) {
                    streamOver = true
                    return
                  }
                  yield* Effect.sleep("1 second")
                }
              })
              const stalled = yield* stream.pipe(
                Stream.tap((event) => handleStreamed(event)),
                Stream.takeUntil(() => ctx.needsCompaction),
                Stream.runDrain,
                Effect.as(false),
                Effect.raceFirst(Effect.as(Effect.raceFirst(stalledAfterLimit, stalledStream), true)),
                Effect.onExit(() => storeEnds),
              )
              if (stalled)
                yield* Effect.fail(
                  new Error(`The model's stream timed out: it was silent for ${ToolTimeout.format(STALLED_STREAM_MS)} in the middle of its step`),
                )
              return
            }
            yield* stream.pipe(
              Stream.takeUntilEffect((event) =>
                handleEvent(event).pipe(Effect.map(() => stopped !== undefined || ctx.needsCompaction)),
              ),
              Stream.runDrain,
              Effect.scoped,
            )
          }).pipe(
            Effect.scoped,
            Busy.track("llm.request", { session: ctx.sessionID, detail: `${input.model.providerID}/${input.model.id}` }),
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) => completingText ? Effect.die(Cause.squash(cause)) : Effect.fail(Cause.squash(cause)),
            ),
            Effect.retry({
              schedule: SessionRetry.policy({
                provider: input.model.providerID,
                failures,
                // Meridian has already tried every account; retrying cannot help, and the step is parked instead.
                while: (error) =>
                  !singleDispatch &&
                  !toolCalled &&
                  !hostedCalled &&
                  !(away && hasEffects) &&
                  !(error instanceof MeridianRouting.DispatchBlocked) &&
                  !(error instanceof MeridianRouting.TierEmpty) &&
                  !SessionPause.refusal(parse(error)),
                parse,
                set: (info) => {
                  retryWait = Busy.swap(retryWait, "retry.wait", {
                    parent: outer,
                    session: ctx.sessionID,
                    detail: `attempt ${info.attempt}`,
                  })
                  return status.set(ctx.sessionID, {
                    type: "retry",
                    attempt: info.attempt,
                    message: info.message,
                    action: info.action,
                    next: info.next,
                  })
                },
              }),
            }),
            Effect.andThen(() =>
              Effect.gen(function* () {
                if (stopped !== undefined) yield* finishStoppedText(stopped)
                if (!ctx.assistantMessage.summary) return
                // A text the provider left open is whole once it gave a reason for the end. Plugins still have to complete it.
                if (!draft && ctx.assistantMessage.finish) yield* finishText()
                // The caller judges a draft itself.
                if (!acceptedNarrative && (stopSequences || !draft)) {
                  throw new Error("Compaction produced no accepted narrative")
                }
              }),
            ),
            Effect.onInterrupt(() => interrupted),
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) => Effect.fail(Cause.squash(cause)),
            ),
            // A failed step may still wait for a plugin's decision when a Stop comes.
            Effect.catch((error) => halt(error, replacement).pipe(Effect.onInterrupt(() => interrupted))),
            Effect.ensuring(Effect.suspend(() => {
              Busy.exit(retryWait)
              return cleanup()
            })),
          )

          if (ctx.refusal || ctx.taken || dispatchBlocked || unavailable) return "stop"
          // A rejection ends the turn. A compaction would go on with it afterwards, and the next prompt gets one anyway.
          if (ctx.blocked) return "stop"
          if (ctx.needsCompaction) return "compact"
          if (ctx.assistantMessage.error) return "stop"
          return "continue"
        })
      }, (work) => work.pipe(Effect.ensuring(Effect.sync(() => {
        abandoned.clear()
        unregister()
      }))))

      return {
        get overflow() {
          return overflow
        },
        get message() {
          return ctx.assistantMessage
        },
        get refusal() {
          return ctx.refusal
        },
        get routeRefusal() {
          return hasEffects ? undefined : routeRefusal
        },
        get tierRefusedBeforeInference() {
          return !hasEffects && tierRefusedBeforeInference
        },
        get hasEffects() {
          return hasEffects
        },
        get dispatchBlocked() {
          return dispatchBlocked
        },
        get unavailable() {
          return unavailable
        },
        get toolCalled() {
          return toolCalled
        },
        get retry() {
          return ctx.retry
        },
        updateToolCall,
        completeToolCall,
        foregroundResult,
        process,
        waitForSnapshots,
        skipSnapshot,
      } satisfies Handle
    })

    return Service.of({ create, settle, discardSnapshots })
  }),
)

// A transaction gives up acquiring SQLite's writer after 60 s. The write that closes a step runs as a finalizer, where
// that defect would end the run and fail every prompt waiting on it, so a writer another process holds longer is
// waited out: retried with backoff for about ten more minutes, and finally logged with the step left uncompleted.
// Only an acquisition timeout is retried; it wrote nothing. The retries run interruptible, so a Stop lands in a
// backoff or while a retry waits for the writer; DatabaseTransaction itself keeps an admitted transaction whole.
// A run that was stopped already would not get any of them. It tries once more, for the few seconds its deadline still
// gives a write: the results of finished calls are lost with this one.
const COMPLETION_RETRY = Schedule.exponential("1 second").pipe(
  Schedule.either(Schedule.spaced("30 seconds")),
  Schedule.take(9),
)

function recordCompletion(write: Effect.Effect<unknown>, sessionID: SessionID, messageID: MessageID, canceled: boolean) {
  const attempt = DatabaseTransaction.Deadline.use((deadline) =>
    write.pipe(
      // One minute an attempt, as COMPLETION_RETRY assumes, and less once the run was stopped.
      Effect.provideService(DatabaseTransaction.Deadline, {
        ...deadline,
        until: (started, now) => Math.min(started + 60_000, deadline.until(started, now)),
      }),
    ),
  ).pipe(
    Effect.catchDefect((defect) => {
      const sqlite = TransactionDiagnostic.get(defect)
      return sqlite?.phase === "acquire" && sqlite.retryAcquisition ? Effect.fail(defect) : Effect.die(defect)
    }),
  )
  return attempt.pipe(
    Effect.tapError((defect) =>
      Effect.logWarning("step completion waiting for the sqlite writer", {
        "session.id": sessionID,
        messageID,
        sqlite: TransactionDiagnostic.get(defect),
      }),
    ),
    Effect.catch(() => canceled ? attempt : attempt.pipe(Effect.retry(COMPLETION_RETRY), Effect.interruptible)),
    Effect.catch((defect) =>
      Effect.logError("step completion not recorded", {
        "session.id": sessionID,
        messageID,
        sqlite: TransactionDiagnostic.get(defect),
      }),
    ),
    Effect.asVoid,
  )
}

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [
    Session.node,
    Config.node,
    Snapshot.node,
    Agent.node,
    LLM.node,
    Permission.node,
    Plugin.node,
    SessionSummary.node,
    SessionStatus.node,
    Image.node,
    EventV2Bridge.node,
    Database.node,
    LiveEvents.node,
  ],
})

export * as SessionProcessor from "./processor"
