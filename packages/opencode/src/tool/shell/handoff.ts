import { Deferred, Effect } from "effect"
import { BackgroundJob } from "@/background/job"
import { ShellID } from "./id"
import { ShellJobRecord } from "./job-record"

type Target = {
  readonly sessionID: string
  readonly messageID: string
  readonly callID: string
  readonly jobID: string
}

export const find = Effect.fn("ShellHandoff.find")(function* (target: Target) {
  const jobs = yield* BackgroundJob.Service
  const job = yield* jobs.get(target.jobID)
  if (
    job?.type !== ShellID.ToolID ||
    job.metadata?.parentSessionId !== target.sessionID ||
    job.metadata?.messageID !== target.messageID ||
    job.metadata?.callID !== target.callID
  )
    return
  return yield* jobs.foreground(job.id)
})

/**
 * Moves the session's running foreground commands to the background, so the step that waits for them ends and opencode
 * can restart without ending them. One that would end with this opencode anyway stays where it is.
 */
export const moveSurviving = Effect.fn("ShellHandoff.moveSurviving")(function* (sessionID: string) {
  const jobs = yield* BackgroundJob.Service
  const running = (yield* jobs.list()).filter(
    (job) =>
      job.type === ShellID.ToolID &&
      job.status === "running" &&
      job.metadata?.parentSessionId === sessionID &&
      ShellJobRecord.open(job.id).handle()?.ready === true,
  )
  yield* Effect.forEach(
    running,
    Effect.fnUntraced(function* (job) {
      const control = yield* jobs.foreground(job.id)
      if (control) yield* control.move("restart")
    }),
    { concurrency: "unbounded", discard: true },
  )
})

export function make(id: string, abort: AbortSignal) {
  const requested = Deferred.makeUnsafe<void>()
  const receipt = Deferred.makeUnsafe<string | undefined>()
  let state: "starting" | "available" | "requested" | "closed" = "starting"
  let movedBy: "restart" | undefined
  let running: Effect.Effect<boolean> = Effect.succeed(false)
  const available = () => state === "available" && !abort.aborted
  const accepted = () => state === "requested"
  return {
    available,
    open(isRunning: Effect.Effect<boolean>) {
      if (state !== "starting" || abort.aborted) return
      running = isRunning
      state = "available"
    },
    close() {
      // Once accepted, exit waits for the original tool fiber to publish the handoff.
      if (state !== "requested") state = "closed"
    },
    accepted,
    /** What moved the command, or undefined when the user did. */
    movedBy: () => movedBy,
    wait: Deferred.await(requested),
    move: (by?: "restart") =>
      Effect.gen(function* () {
        if (accepted()) return yield* Deferred.await(receipt)
        if (!available() || !(yield* running)) return
        if (accepted()) return yield* Deferred.await(receipt)
        if (!available()) return
        state = "requested"
        movedBy = by
        Deferred.doneUnsafe(requested, Effect.void)
        return yield* Deferred.await(receipt)
      }),
    confirm: Deferred.succeed(receipt, id),
    decision: Deferred.await(receipt),
    refuse: Effect.sync(() => {
      state = "closed"
    }).pipe(Effect.andThen(Deferred.succeed(receipt, undefined))),
    finish: Deferred.succeed(receipt, undefined),
  }
}

export * as ShellHandoff from "./handoff"
