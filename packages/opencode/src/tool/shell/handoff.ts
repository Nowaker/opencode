import { Deferred, Effect } from "effect"
import { BackgroundJob } from "@/background/job"
import type { ToolBackground } from "../background"
import { ShellID } from "./id"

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

export function make(id: string, abort: AbortSignal) {
  const requested = Deferred.makeUnsafe<void>()
  const receipt = Deferred.makeUnsafe<string | undefined>()
  const opened = Deferred.makeUnsafe<void>()
  let state: "starting" | "available" | "requested" | "closed" = "starting"
  let movedBy: ToolBackground.Reason | undefined
  let running: Effect.Effect<boolean> = Effect.succeed(false)
  const available = () => state === "available" && !abort.aborted
  const accepted = () => state === "requested"
  return {
    available,
    open(isRunning: Effect.Effect<boolean>) {
      if (state !== "starting" || abort.aborted) return
      running = isRunning
      state = "available"
      Deferred.doneUnsafe(opened, Effect.void)
    },
    /** Completes when the command runs and can be moved; never for one that ends before that. */
    opened: Deferred.await(opened),
    close() {
      // Once accepted, exit waits for the original tool fiber to publish the handoff.
      if (state !== "requested") state = "closed"
    },
    accepted,
    /** Why the command moved, or undefined when the user moved it. */
    movedBy: () => movedBy,
    wait: Deferred.await(requested),
    move: (reason?: ToolBackground.Reason) =>
      Effect.gen(function* () {
        if (accepted()) return yield* Deferred.await(receipt)
        if (!available() || !(yield* running)) return
        if (accepted()) return yield* Deferred.await(receipt)
        if (!available()) return
        state = "requested"
        movedBy = reason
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
