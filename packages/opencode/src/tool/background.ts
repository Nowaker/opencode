import path from "path"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Latch, Option } from "effect"
import { Identifier } from "@opencode-ai/core/id/id"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import type { BackgroundJob } from "@/background/job"
import { InstanceRef } from "@/effect/instance-ref"
import type { EventV2Bridge } from "@/event-v2-bridge"
import { OwnerQuiescence } from "@/owner/quiescence"
import type { SessionAbort } from "@/session/abort"
import { SessionID, type MessageID } from "@/session/schema"
import { errorMessage } from "@/util/error"
import { ShellID } from "./shell/id"
import { ShellJobRecord } from "./shell/job-record"
import { ToolID } from "./schema"
import { tail } from "./tail"
import { ToolTimeout } from "./timeout"
import { TRUNCATION_DIR } from "./truncation-dir"

/*
 * Moves a tool call that takes long to the background (`tool_background`). The call itself is not touched: it already
 * runs in a fiber of its own, and only the step's wait for it ends, with an answer that says it still runs. A job then
 * waits for the call, which keeps the owner busy, and `shell.background.exited` reports how it ended. The engine never
 * starts a turn for that: whoever delivers the event decides when the session reads it.
 *
 * bash moves its own commands (`ShellHandoff`), because their output goes to a file from then on. It only takes `Due`
 * from here.
 */

type Settings = NonNullable<ConfigV1.Info["tool_background"]>
type OnMessage = Required<NonNullable<Settings["on_message"]>>

/** How a message reached the session; each kind has its own `tool_background.on_message` switch. */
export type Arrival = keyof OnMessage
/** Why a call moves by itself: a message waits for the turn, or it ran for `tool_background.after`. */
export type Reason = Arrival | "time"

export interface Times {
  readonly after_message: number | false
  readonly after: number | false
}

const ON_MESSAGE: OnMessage = { prompt: true, wake_now: true, wake_later: false, wake_never: false }
const AFTER_MESSAGE_MS = 10_000
const AFTER_MS = 60_000
const TIMEOUT_MS = 2 * 60 * 60 * 1000
/** A call this close to its end when the turn is stopped is not worth moving. Below the time its step waits for it. */
const STOP_GRACE_MS = 100
/** How long whoever stops what a turn left running waits for the calls to be gone. */
const STOP_WAIT_MS = 10_000
/** How much of a result its notice carries; the rest is in the output file. */
const NOTICE_LINES = 400
const NOTICE_BYTES = 16 * 1024
const MAX_SUMMARY_LENGTH = 200

export const JOB_TYPE = "tool"

export function onMessage(config: Pick<ConfigV1.Info, "tool_background">): OnMessage {
  return { ...ON_MESSAGE, ...config.tool_background?.on_message }
}

let endsWithTurn = false

/** For a process that exits when its turn ends, like `opencode run`: a call left behind would end with it. */
export function keepInForeground() {
  endsWithTurn = true
}

export function enabled(config: Pick<ConfigV1.Info, "tool_background">) {
  return endsWithTurn ? undefined : config.tool_background
}

/** When calls of `tool` move, or undefined for never. An entry naming the tool wins over what the tool declares. */
export function times(
  config: Pick<ConfigV1.Info, "tool_background">,
  tool: { readonly id: string; readonly background?: false },
): Times | undefined {
  const general = enabled(config)
  // All of a question's call is the wait for a person, which no clock counts.
  if (!general || tool.id === "question") return
  const own = general.tools && Object.hasOwn(general.tools, tool.id) ? general.tools[tool.id] : undefined
  if (own === false || (!own && tool.background === false)) return
  return {
    after_message: own?.after_message ?? general.after_message ?? AFTER_MESSAGE_MS,
    after: own?.after ?? general.after ?? AFTER_MS,
  }
}

/** How long a call has been executing. It stands still while the call waits for a permission or a person. */
export function makeClock() {
  const running = Latch.makeUnsafe(false)
  let elapsed = 0
  let since: number | undefined
  let holds = 0
  const resume = () => {
    since = performance.now()
    running.openUnsafe()
  }
  return {
    start: resume,
    running: () => since !== undefined,
    hold: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const counting = since !== undefined || holds > 0
          if (since !== undefined) {
            elapsed += performance.now() - since
            since = undefined
            running.closeUnsafe()
          }
          // Before the call executes nothing runs yet, and `start` begins it.
          if (counting) holds++
          return counting
        }),
        () => effect,
        (counting) =>
          Effect.sync(() => {
            if (!counting) return
            holds--
            if (holds === 0) resume()
          }),
      ),
    /** Completes once the call has executed for `ms`, and only while it executes. */
    reached: (ms: number | false): Effect.Effect<void> =>
      ms === false
        ? Effect.never
        : Effect.gen(function* () {
            while (true) {
              yield* running.await
              const left = ms - elapsed - (since === undefined ? 0 : performance.now() - since)
              if (left <= 0) return
              yield* Effect.sleep(left)
            }
          }),
  }
}
export type Clock = ReturnType<typeof makeClock>

/** Completes when the call has to move. The time without a message runs during a pause too, which waits for this step. */
function due(clock: Clock, times: Times, waitingMessage: Effect.Effect<Arrival>): Effect.Effect<Reason> {
  return Effect.raceFirst(
    clock.reached(times.after).pipe(Effect.as("time" as const)),
    clock.reached(times.after_message).pipe(
      Effect.andThen(waitingMessage),
      // The time still counts without it.
      Effect.catchCause((cause) =>
        Effect.logWarning("could not tell whether a message waits for a tool call", { cause }).pipe(Effect.andThen(Effect.never)),
      ),
      // The message can come while the call waits for a person.
      Effect.tap(() => clock.reached(0)),
    ),
  )
}

/** bash's own `due`, counted from when it is run. Undefined where no command moves by itself. */
export const Due = Context.Reference<((options: { readonly onlyMessage: boolean }) => Effect.Effect<Reason>) | undefined>(
  "@opencode/ToolBackground/Due",
  { defaultValue: () => undefined },
)

export function shellDue(host: Host | undefined, times: Times | undefined) {
  if (!host || !times) return
  return (options: { readonly onlyMessage: boolean }) =>
    Effect.suspend(() => {
      const clock = makeClock()
      clock.start()
      return due(clock, options.onlyMessage ? { ...times, after: false } : times, host.waitingMessage)
    })
}

type Work = {
  readonly tool: string
  readonly command: string
  /** It may change files, which an undo is about to put back. Everything but a lookup. */
  readonly changes: boolean
}

/*
 * The calls that moved to the background by themselves and still run, by job. Once a person stopped the turn a call moved
 * in, its end must not start another one, a second stop ends the call too, and an undo of a bash command ends it. The
 * first two hold until the session's next turn begins: from then on the model waits for the call again. A bash command that
 * outlives this process has the same in its record, for whoever follows it next.
 */
type SelfMoved = {
  readonly sessionID: SessionID
  /** The run it moved in. A stop marks that itself, also after the call moved. */
  readonly run: SessionAbort.State | undefined
  readonly work: Work | undefined
  /** Done once the call is over. The status of its job says so before a cancelled command's process is gone. */
  readonly over: Deferred.Deferred<void>
  thisTurn: boolean
  stopped: boolean
  /** Set while an undo is about to take the message with the call back. Then nobody has to be told how it ended. */
  undoing: Deferred.Deferred<boolean> | undefined
  /** False once this process let go of a command that goes on. Another one may follow it to its end. */
  followed: boolean
}
const selfMoved = new Map<string, SelfMoved>()
const turnsBegan = new Map<SessionID, number>()
/** Who waits for the end of a command that did not move by itself. */
const awaited = new Map<string, Deferred.Deferred<void>>()

/** Done once the background command is over, which the status of its job says before its process is gone. */
function over(id: string) {
  const known = selfMoved.get(id)?.over ?? awaited.get(id)
  if (known) return known
  const made = Deferred.makeUnsafe<void>()
  awaited.set(id, made)
  return made
}

const leftByStop = (call: SelfMoved | undefined) =>
  call !== undefined && (call.stopped || (call.thisTurn && call.run?.canceled?.endsTurn === true))

/** The session's calls whose ends start no turn by themselves, since a person stopped the turn they moved in. */
export const leftIn = (sessionID: string) =>
  [...selfMoved].flatMap(([id, call]) => (call.sessionID === sessionID && leftByStop(call) ? [id] : []))

/** Stores with a command what its next follower has to know of its turn. */
function remember(id: string, call: SelfMoved) {
  if (call.work?.tool !== ShellID.ToolID) return
  if (leftByStop(call)) return ShellJobRecord.setTurn(id, "stopped")
  if (!call.thisTurn) ShellJobRecord.setTurn(id, "past")
}

/** Notes a call as it moves. */
export function noteMoved(id: string, sessionID: SessionID, run: SessionAbort.State | undefined, work?: Work) {
  // A stopped run can still be ending while the session's next turn has begun, which waits for the call.
  const late = run?.canceled !== undefined && run.canceled.at <= (turnsBegan.get(sessionID) ?? 0)
  const call = {
    sessionID,
    run,
    work,
    over: Deferred.makeUnsafe<void>(),
    thisTurn: !late,
    stopped: false,
    undoing: undefined,
    followed: true,
  }
  selfMoved.set(id, call)
  remember(id, call)
}

const movedByItself = (info: ShellJobRecord.Info) =>
  info.reason !== undefined && info.reason !== "requested" && info.reason !== "user"

/** Before this process lets go of a command that goes on. */
export function noteReleased(id: string) {
  const call = selfMoved.get(id)
  if (!call) return
  remember(id, call)
  call.followed = false
}

/** Notes a command that this process follows from here on, and that moved by itself here or in an earlier opencode. */
export function noteFollowed(info: ShellJobRecord.Info) {
  if (!movedByItself(info)) return
  const sessionID = SessionID.make(info.sessionID)
  const known = selfMoved.get(info.id)
  const past = info.turn === "past" || (!known && turnsBegan.has(sessionID))
  const call: SelfMoved = known ?? {
    sessionID,
    run: undefined,
    work: { tool: ShellID.ToolID, command: info.command, changes: true },
    over: awaited.get(info.id) ?? Deferred.makeUnsafe(),
    thisTurn: true,
    stopped: false,
    undoing: undefined,
    followed: true,
  }
  call.followed = true
  if (past) call.thisTurn = false
  // An undo that is stopping the command goes on over this.
  if (!call.undoing) call.stopped = !past && (call.stopped || info.turn === "stopped")
  selfMoved.set(info.id, call)
  remember(info.id, call)
}

/** Forgets a call as it ends, and tells whether its turn was stopped, so that its end starts no other. */
export function noteEnded(id: string) {
  const call = selfMoved.get(id)
  const stopped = leftByStop(call)
  selfMoved.delete(id)
  const waiting = call?.over ?? awaited.get(id)
  awaited.delete(id)
  if (waiting) Deferred.doneUnsafe(waiting, Effect.void)
  return stopped
}

/** Whether an undo takes the call back. Waits for one that has begun, which can still fail. Asked before `noteEnded`. */
export function takenBack(id: string): Effect.Effect<boolean> {
  const undoing = selfMoved.get(id)?.undoing
  return undoing ? Deferred.await(undoing) : Effect.succeed(false)
}

export function beginTurn(sessionID: SessionID) {
  turnsBegan.set(sessionID, Date.now())
  for (const [id, call] of selfMoved) {
    if (call.sessionID !== sessionID || !(call.thisTurn || call.stopped)) continue
    call.thisTurn = false
    call.stopped = false
    remember(id, call)
  }
}

/** A person ends the session's turn, which a pause may have split into several runs. */
export function stopTurn(sessionID: SessionID) {
  for (const [id, call] of selfMoved) {
    if (call.sessionID !== sessionID || !call.thisTurn) continue
    call.stopped = true
    remember(id, call)
  }
}

export interface Running {
  readonly id: string
  readonly tool: string
  /** The command, or what another tool was asked, on one line. */
  readonly command: string
  /** It moved by itself during the turn a person then stopped, so another stop ends it. */
  readonly leftByStop: boolean
  /** The session of a background subagent. */
  readonly childSessionID?: string
  /** Names the current run of a background subagent. It is another one once the subagent has been continued. */
  readonly run?: string
}

/** The session's commands and calls that run in the background, oldest first. */
export const running = Effect.fn("ToolBackground.running")(function* (jobs: BackgroundJob.Interface, sessionID: SessionID) {
  return (yield* jobs.list())
    .filter(
      (job) =>
        job.status === "running" &&
        (job.type === ShellID.ToolID || job.type === JOB_TYPE) &&
        job.metadata?.background === true &&
        job.metadata.parentSessionId === sessionID,
    )
    .toSorted((a, b) => a.started_at - b.started_at)
    .map((job): Running => {
      const { tool, command } = job.metadata ?? {}
      return {
        id: job.id,
        tool: typeof tool === "string" ? tool : ShellID.ToolID,
        command: oneLine(typeof command === "string" ? command : ""),
        leftByStop: leftByStop(selfMoved.get(job.id)),
      }
    })
})

/** How long to wait for a call that was told to stop. What stops a command may never return. */
export const StopWait = Context.Reference<number>("@opencode/ToolBackground/StopWait", {
  defaultValue: () => STOP_WAIT_MS,
})

/**
 * Stops what a stopped turn left running, and nothing that somebody put in the background on purpose. With `only`, exactly
 * the calls it names, whoever put them there: somebody was shown them and wants them gone.
 */
export const stopLeft = Effect.fn("ToolBackground.stopLeft")(function* (
  jobs: BackgroundJob.Interface,
  sessionID: SessionID,
  only?: Pick<ReadonlySet<string>, "has">,
) {
  const wait = yield* StopWait
  const left = (yield* running(jobs, sessionID)).filter((call) => (only ? only.has(call.id) : call.leftByStop))
  return yield* Effect.forEach(
    left,
    Effect.fnUntraced(function* (call) {
      const ending = call.tool === ShellID.ToolID ? over(call.id) : undefined
      const stopping = yield* jobs.cancel(call.id).pipe(Effect.forkDetach({ startImmediately: true }))
      if (ending) return { ...call, ended: Option.isSome(yield* Deferred.await(ending).pipe(Effect.timeoutOption(wait))) }
      // Another tool can ignore its signal, and nothing waits for it any more. Only one that a cancel no longer found
      // running has ended for certain, unless another stop had just told it to.
      const told = yield* Fiber.join(stopping).pipe(Effect.timeoutOption(wait))
      const gone = Option.isSome(told) && told.value === undefined
      return { ...call, ended: gone && (yield* jobs.get(call.id))?.status !== "cancelled" }
    }),
    { concurrency: "unbounded" },
  )
})

/**
 * The calls among `calls` that moved by themselves, still run and may change files. Commands are left to `stopUndone`,
 * since nothing else can be ended for certain.
 */
export function changing(sessionID: SessionID, calls: ReadonlySet<string>) {
  return [...selfMoved].flatMap(([id, { sessionID: owner, work }]) =>
    owner === sessionID && calls.has(id) && work?.changes && work.tool !== ShellID.ToolID ? [work] : [],
  )
}

/**
 * The commands among `calls` that moved by themselves and may still run, but that another opencode follows, or nobody yet
 * after a restart: a stop from here does not reach them. Forgets those that ended there, which nobody tells this process.
 */
export const elsewhere = Effect.fn("ToolBackground.elsewhere")(function* (sessionID: SessionID, calls: ReadonlySet<string>) {
  if (calls.size === 0) return []
  const running = yield* ShellJobRecord.running(calls)
  for (const [id, call] of selfMoved)
    if (!call.followed && calls.has(id) && !running.some((info) => info.id === id)) noteEnded(id)
  return running.flatMap((info) =>
    info.sessionID === sessionID && movedByItself(info) && !selfMoved.get(info.id)?.followed
      ? [{ tool: ShellID.ToolID, command: oneLine(info.command) }]
      : [],
  )
})

/**
 * Stops the bash commands among `calls` that moved by themselves, whose writes could land on files an undo is about to put
 * back, and returns once they are gone. `stuck` names those that were not gone in time, also when somebody else had told
 * them to stop. The rest of what the session still runs is only named.
 *
 * The scope is the undo. How it closes decides whether the end of a stopped command still has to be told: after an undo
 * that failed the message with the call stays, and the model waits to hear of it.
 */
export const stopUndone = Effect.fn("ToolBackground.stopUndone")(function* (
  jobs: BackgroundJob.Interface,
  sessionID: SessionID,
  calls: ReadonlySet<string>,
) {
  const wait = yield* StopWait
  const before = yield* running(jobs, sessionID)
  const undone = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const undoing = Deferred.makeUnsafe<boolean>()
      return [...selfMoved].flatMap(([id, call]) => {
        if (call.sessionID !== sessionID || call.work?.tool !== ShellID.ToolID || !calls.has(id)) return []
        // The turn is taken back, so the end of its command starts no other.
        call.stopped = true
        call.undoing = undoing
        return [{ id, call, undoing, tool: ShellID.ToolID, command: oneLine(call.work.command) }]
      })
    }),
    (undone, exit) =>
      Effect.sync(() => {
        for (const { call, undoing } of undone) {
          if (call.undoing === undoing) call.undoing = undefined
          Deferred.doneUnsafe(undoing, Effect.succeed(Exit.isSuccess(exit)))
        }
      }),
  )
  const ended = yield* Effect.forEach(
    undone,
    Effect.fnUntraced(function* ({ id, call }) {
      yield* jobs.cancel(id).pipe(Effect.forkDetach({ startImmediately: true }))
      return Option.isSome(yield* Deferred.await(call.over).pipe(Effect.timeoutOption(wait)))
    }),
    { concurrency: "unbounded" },
  )
  return {
    stopped: undone.filter((_, index) => ended[index]),
    stuck: undone.filter((_, index) => !ended[index]),
    left: before.filter((call) => !undone.some((item) => item.id === call.id)),
    wait,
  }
})

/** What the session's loop gives its tool calls. Calls of a session without one neither move nor outlive a stop. */
export interface Host {
  /** Completes once a stored message that the running turn reads at its next step asks its calls to move. */
  readonly waitingMessage: Effect.Effect<Arrival>
  readonly jobs: BackgroundJob.Interface
  readonly events: Context.Service.Shape<typeof EventV2Bridge.Service>
}

export interface Output {
  readonly title: string
  readonly metadata: Record<string, any>
  readonly output: string
  readonly attachments?: readonly { readonly mime: string; readonly url: string }[]
}

/** What the step gets instead of the result. */
export type Moved = Omit<Output, "attachments">

interface Input<A extends Output> {
  readonly host: Host
  readonly run: SessionAbort.State | undefined
  readonly call: {
    readonly tool: string
    readonly args: Record<string, unknown>
    readonly sessionID: SessionID
    readonly messageID: MessageID
    readonly callID: string
  }
  readonly times: Times | undefined
  /** The call's own time limit, and the one for a moved call that has none. */
  readonly limit: ToolTimeout.Setting
  readonly timeout: number | undefined
  /** A person who stops the turn stops this call too. Any other call that is executing by then finishes. */
  readonly stops: boolean
  /** It may change something, here or elsewhere. */
  readonly changes: boolean
  readonly parent: AbortSignal | undefined
  readonly work: (signal: AbortSignal, clock: Clock) => Promise<A>
  /** What the call has reported of itself so far, such as the subagent it started. */
  readonly progress: () => { readonly title?: string; readonly metadata: Record<string, unknown> }
  /** Stores a result the ended step no longer takes from the stream. */
  readonly store: (output: Moved) => Effect.Effect<void>
  readonly report: (metadata: Record<string, unknown>) => Effect.Effect<void>
  readonly write: (text: string) => Effect.Effect<string>
}

/** Runs a call until it ends or moves, and answers with its result or with the word that it still runs. */
export const supervise = Effect.fn("ToolBackground.supervise")(function* <A extends Output>(input: Input<A>) {
  const link = new AbortController()
  const clock = makeClock()
  const startedAt = Date.now()
  const outcome = Deferred.makeUnsafe<A, unknown>()
  input.work(link.signal, clock).then(
    (value) => Deferred.doneUnsafe(outcome, Effect.succeed(value)),
    (error: unknown) => Deferred.doneUnsafe(outcome, Effect.fail(error)),
  )
  const move = (reason: Reason | "stopped") => moveCall({ ...input, link, startedAt, outcome, reason })
  const ended = Deferred.await(outcome).pipe(Effect.exit)
  const stopped = Effect.callback<"stopped">((resume) => {
    const parent = input.parent
    if (!parent) return
    const onStop = () => resume(Effect.succeed("stopped" as const))
    if (parent.aborted) return onStop()
    parent.addEventListener("abort", onStop, { once: true })
    return Effect.sync(() => parent.removeEventListener("abort", onStop))
  })

  const settled = Effect.raceFirst(ended.pipe(Effect.as("ended" as const)), stopped)

  const reason: Reason | undefined = yield* Effect.raceFirst(
    settled.pipe(Effect.as(undefined)),
    input.times ? due(clock, input.times, input.host.waitingMessage) : Effect.never,
  )
  // A cancel is recorded on the run before it reaches the call's signal. It decides about a call that has not moved.
  if (reason && !Deferred.isDoneUnsafe(outcome) && !input.run?.metadata) {
    const moved = yield* move(reason)
    if (moved) return moved
  }
  if ((yield* settled) === "ended") return yield* Deferred.await(outcome)

  if (!input.stops && input.run?.canceled?.endsTurn && clock.running()) {
    if (yield* ended.pipe(Effect.timeoutOption(STOP_GRACE_MS), Effect.map((exit) => exit._tag === "Some")))
      return yield* Deferred.await(outcome)
    const moved = yield* move("stopped")
    if (moved) return moved
  }
  link.abort(input.parent?.reason)
  return yield* Deferred.await(outcome)
})

type Ending = {
  readonly status: (typeof ShellBackgroundEvent.Exited.data.Type)["status"]
  readonly output: string
  readonly outputPath?: string
}

const moveCall = Effect.fn("ToolBackground.move")(function* <A extends Output>(
  input: Input<A> & {
    readonly link: AbortController
    readonly startedAt: number
    readonly outcome: Deferred.Deferred<A, unknown>
    readonly reason: Reason | "stopped"
  },
) {
  const { call, host, outcome, startedAt } = input
  const id = Identifier.ascending("job")
  const instance = yield* InstanceRef
  const timeout = input.timeout ?? TIMEOUT_MS
  const subject = { sessionID: call.sessionID, id, tool: call.tool, command: summary(call.args), title: titleOf(call.args), startedAt }
  const announced = Deferred.makeUnsafe<void>()
  let published = false

  const publish = (ending: Ending) =>
    Effect.gen(function* () {
      // A listener that saw the end first would record a call that never ends.
      yield* Deferred.await(announced)
      const job = yield* host.jobs.get(id)
      const cut = tail(ending.output, NOTICE_LINES, NOTICE_BYTES)
      const outputPath = ending.outputPath ?? (cut.cut ? yield* input.write(ending.output) : "")
      // Asked last: a stop can still come while the output is written.
      const turnStopped = noteEnded(id)
      yield* host.events.publish(ShellBackgroundEvent.Exited, {
        ...subject,
        status: ending.status,
        ...(turnStopped && { turnStopped: true }),
        ...(ending.status === "cancelled" &&
          job?.cancelReportedBy === "background_cancel" && { reportedBy: "background_cancel" as const }),
        durationMs: Math.max(0, Date.now() - startedAt),
        outputPath,
        output: cut.text,
        ...(cut.cut && { outputCut: true }),
      })
    }).pipe(
      Effect.provideService(InstanceRef, instance),
      Effect.catchCause((cause) => Effect.logError("the end of a background call was not published", { id, cause })),
      Effect.ensuring(Effect.sync(() => noteEnded(id))),
      Effect.when(Effect.sync(() => {
        const first = !published
        published = true
        return first
      })),
      Effect.uninterruptible,
    )

  const follow = Effect.gen(function* () {
    const ended = Deferred.await(outcome).pipe(Effect.exit)
    const exit = yield* input.limit === false
      ? ended.pipe(Effect.timeoutOption(Math.max(0, timeout - (Date.now() - startedAt))))
      : ended.pipe(Effect.map(Option.some))
    if (Option.isNone(exit)) {
      const error = new ToolTimeout.Ended(
        `tool call ran for ${ToolTimeout.format(timeout)} (config: tool_background.timeout) and was told to stop`,
      )
      input.link.abort(error)
      return unknown(error)
    }
    if (Exit.isSuccess(exit.value)) return yield* completed(exit.value.value)
    const error = Cause.squash(exit.value.cause)
    return error instanceof ToolTimeout.Ended ? unknown(error) : { status: "failed" as const, output: errorMessage(error) }
  })

  noteMoved(id, call.sessionID, input.run, { tool: call.tool, command: subject.command, changes: input.changes })
  const job = yield* host.jobs
    .start({
      id,
      type: JOB_TYPE,
      title: `${call.tool} ${subject.command}`,
      metadata: {
        background: true,
        parentSessionId: call.sessionID,
        messageID: call.messageID,
        callID: call.callID,
        tool: call.tool,
        command: subject.command,
        title: subject.title,
        startedAt,
      },
      canReportCancellation: Effect.sync(() => !Deferred.isDoneUnsafe(outcome)),
      run: follow.pipe(
        Effect.flatMap(publish),
        Effect.onInterrupt(() =>
          Effect.gen(function* () {
            input.link.abort(new ToolTimeout.Ended("the background call was cancelled"))
            const job = yield* host.jobs.get(id).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
            // Only a cancel marks the job first. Otherwise the instance is going away, with the call or without it.
            yield* publish(
              job?.status === "cancelled"
                ? {
                    status: "cancelled",
                    output:
                      "It was told to stop. A tool can ignore that, so check what it did before repeating the call.",
                  }
                : { status: "unknown", output: "OpenCode closed the project while this call ran." },
            )
          }),
        ),
        Effect.as(""),
      ),
    })
    .pipe(
      // Real work even while its session waits for an unpause.
      OwnerQuiescence.subject(undefined),
      Effect.catchCause((cause) =>
        Effect.logWarning("a tool call could not move to the background", { tool: call.tool, cause }).pipe(Effect.as(undefined)),
      ),
    )
  if (!job) {
    noteEnded(id)
    return
  }

  const progress = input.progress()
  const moved: Moved = {
    title: progress.title ?? subject.command,
    metadata: { ...progress.metadata, background: true, jobId: id, movedBy: input.reason, truncated: false },
    output: answer(input.reason, { id, startedAt, tool: call.tool, command: subject.command, times: input.times }),
  }
  const attempt = <E, R>(work: Effect.Effect<unknown, E, R>) =>
    work.pipe(Effect.catchCause((cause) => Effect.logWarning("a moved call was not recorded", { id, cause })))
  yield* attempt(input.parent?.aborted ? input.store(moved) : input.report({ background: true, jobId: id }))
  yield* attempt(
    host.events.publish(ShellBackgroundEvent.Started, {
      ...subject,
      messageID: call.messageID,
      callID: call.callID,
      outputPath: "",
      reason: input.reason === "time" || input.reason === "stopped" ? input.reason : "message",
      // The call's own limit does not count the time it waited for a person.
      timeoutMs: input.limit === false ? timeout : Date.now() - startedAt + input.limit,
      cancelToolReceipt: 1,
    }),
  )
  Deferred.doneUnsafe(announced, Effect.void)
  return moved
}, Effect.uninterruptible)

function answer(
  reason: Reason | "stopped",
  call: { id: string; startedAt: number; tool: string; command: string; times: Times | undefined },
) {
  const why =
    reason === "stopped"
      ? `The turn was stopped while this call was executing. It may be changing something, so it goes on in the background as ${call.id}.`
      : reason === "time"
        ? `This call has run for ${ToolTimeout.format(call.times?.after || 0)}, so it moved to the background as ${call.id}.`
        : `A message is waiting for you, so this call moved to the background as ${call.id}: you can read the message as soon as this step ends.`
  return [
    why,
    `Call: ${call.tool} ${call.command}, began ${new Date(call.startedAt).toISOString()}.`,
    `It is still running: do not make the same call again, and start nothing that depends on its result before you have it. You will be told once how it ended; do not poll it or sleep waiting for it.`,
    ...(reason === "stopped" || reason === "time" ? [] : [`If the message asks you to stop it, cancel background job ${call.id}.`]),
  ].join("\n")
}

const unknown = (error: Error): Ending => ({
  status: "unknown",
  output:
    error instanceof ToolTimeout.ExceededError
      ? error.message
      : `${error.message}. Nothing waited for its answer after that, so it may have done all, part or none of its work: check before repeating it.`,
})

const completed = Effect.fnUntraced(function* (value: Output) {
  const files = yield* Effect.forEach(value.attachments ?? [], saveAttachment)
  const outputPath: unknown = value.metadata.outputPath
  return {
    status: "completed" as const,
    output: [value.output, ...files].filter(Boolean).join("\n"),
    ...(value.metadata.truncated === true && typeof outputPath === "string" && { outputPath }),
  }
})

/** A notice is text, so an image or a PDF goes to a file the model can read. */
const saveAttachment = Effect.fnUntraced(function* (attachment: { readonly mime: string; readonly url: string }) {
  if (!attachment.url.startsWith("data:")) return `Attachment (${attachment.mime}): ${attachment.url}`
  const extension = attachment.mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin"
  const file = path.join(TRUNCATION_DIR, `${ToolID.ascending()}.${extension}`)
  return yield* Effect.tryPromise(async () => Bun.write(file, await (await fetch(attachment.url)).arrayBuffer())).pipe(
    Effect.as(`Attachment (${attachment.mime}) saved to: ${file}`),
    Effect.catch((error) => Effect.succeed(`Attachment (${attachment.mime}) could not be saved: ${errorMessage(error)}`)),
  )
})

/** What names a call to a person: its description, or the first text it was given, such as an address. */
export function titleOf(args: Record<string, unknown>) {
  const text = [args.description, ...Object.values(args)].find((value) => typeof value === "string" && value.trim())
  return typeof text === "string" ? oneLine(text) : summary(args)
}

/** What the call was asked, on one line. */
function summary(args: Record<string, unknown>) {
  const values = Object.values(args)
  return oneLine(values.length === 1 && typeof values[0] === "string" ? values[0] : JSON.stringify(args))
}

export function oneLine(value: string) {
  const text = value.replace(/\s+/g, " ").trim()
  return text.length > MAX_SUMMARY_LENGTH ? `${text.slice(0, MAX_SUMMARY_LENGTH - 1)}…` : text
}

export * as ToolBackground from "./background"
