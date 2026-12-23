import { Context, Deferred, Effect } from "effect"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { BackgroundJob } from "@/background/job"
import { ShellID } from "./id"

type Target = {
  readonly sessionID: string
  readonly messageID: string
  readonly callID: string
  readonly jobID: string
}

type OnMessage = Required<NonNullable<NonNullable<ConfigV1.Info["bash_background"]>["on_message"]>>

/** How a message reached the session; each kind has its own `bash_background.on_message` switch. */
export type Arrival = Exclude<keyof OnMessage, "min_runtime">

const ON_MESSAGE: OnMessage = {
  prompt: true,
  wake_now: true,
  wake_later: false,
  wake_never: false,
  min_runtime: 10_000,
}

export function onMessage(config: Pick<ConfigV1.Info, "bash_background">): OnMessage {
  return { ...ON_MESSAGE, ...config.bash_background?.on_message }
}

/**
 * Completes once a stored message that the running turn reads at its next step asks its foreground commands to move.
 * The session's loop provides it around each tool call; without one, no message moves a command.
 */
export const WaitingMessage = Context.Reference<Effect.Effect<Arrival> | undefined>("@opencode/ShellHandoff/WaitingMessage", {
  defaultValue: () => undefined,
})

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
  let movedBy: Arrival | undefined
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
    /** The message that moved the command, or undefined when the user did. */
    movedBy: () => movedBy,
    wait: Deferred.await(requested),
    move: (arrival?: Arrival) =>
      Effect.gen(function* () {
        if (accepted()) return yield* Deferred.await(receipt)
        if (!available() || !(yield* running)) return
        if (accepted()) return yield* Deferred.await(receipt)
        if (!available()) return
        state = "requested"
        movedBy = arrival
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
