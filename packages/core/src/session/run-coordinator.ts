export * as SessionRunCoordinator from "./run-coordinator.js"

import { withoutParentSpan } from "@opencode/util/observability/tracing"
import { Cause, Deferred, Effect, Exit, Fiber, FiberSet, Scope } from "effect"
import { Event } from "@opencode/schema/event"
import type { EngineStop } from "../engine-stop.js"

/** Serializes execution for each key while allowing different keys to run concurrently. */
export interface Coordinator<Key, E, Reason = never> {
  /** The active execution's identity (its `Execution.Started` event ID), or null while idle. */
  readonly identity: (key: Key) => Event.ID | null
  /** Interrupts the active execution only while its identity is still `expected`. */
  readonly compareAndInterrupt: (key: Key, expected: Event.ID, reason?: Reason) => boolean
  /** Snapshots keys with an execution owned by this coordinator. */
  readonly active: Effect.Effect<ReadonlySet<Key>>
  /** Snapshots keys genuinely draining: owned and not stopping. Settlement windows are excluded. */
  readonly draining: Effect.Effect<ReadonlySet<Key>>
  /** Snapshots non-stopping keys, including their settlement window until the settled hook completes. */
  readonly activeNonStopping: Effect.Effect<ReadonlySet<Key>>
  /** Checks ownership for one key, including cleanup and terminal settlement. */
  readonly isActive: (key: Key) => Effect.Effect<boolean>
  /**
   * Starts an execution while idle, or joins the active execution and returns its exit.
   * `continued` starts it inside an interrupted turn instead of at fresh work. A closed engine refuses a fresh start.
   */
  readonly run: (key: Key, options?: { readonly continued?: boolean }) => Effect.Effect<void, E | EngineStop.RefusedError>
  /** Rings the doorbell, then pokes the key. */
  readonly wake: (key: Key) => Effect.Effect<void>
  /**
   * Checks the doorbell without ringing it: an idle key whose doorbell rings starts an execution;
   * an active one checks again before it settles. A start refused by a closed engine leaves the
   * doorbell ringing for the next engine.
   */
  readonly poke: (key: Key) => Effect.Effect<void>
  /**
   * Stops the active execution. Idle or already stopping keys are not interrupted again, though
   * an in-memory doorbell is still silenced. Resolves once the interruption is accepted, not
   * when cleanup settles: the execution fiber finishes its finalizers and settled hook on its own
   * time. Returns whether an active execution was interrupted. Callers silence a durable doorbell
   * themselves, atomically with this call; the default in-memory doorbell is silenced here.
   */
  readonly interrupt: (key: Key, reason?: Reason) => Effect.Effect<boolean>
  /** Why the key's execution is being stopped, once `interrupt` stopped it; undefined for teardown or when running. */
  readonly interruption: (key: Key) => Reason | undefined
  /** Resolves once no execution is active for the key. Returns immediately when already idle and never starts work. */
  readonly awaitIdle: (key: Key) => Effect.Effect<void>
}

/** Where a key's owed drains are recorded. */
export interface Doorbell<Key> {
  readonly ring: (key: Key) => Effect.Effect<void>
  readonly peek: (key: Key) => Effect.Effect<boolean>
  /**
   * Clears the doorbell for the next drain of a busy period. `live` must be read atomically with
   * the clear: once it is false the execution is stopping, and the doorbell belongs to whoever
   * stopped it.
   */
  readonly take: (key: Key, live: () => boolean) => Effect.Effect<boolean>
}

/**
 * What the started hook decided: `true` when it took the doorbell itself, `"silenced"` when the
 * doorbell went quiet before the execution could take it (the busy period ends without draining or
 * settling), or nothing to let the coordinator take the doorbell itself.
 */
export type Started = "silenced" | boolean | void

/**
 * One execution is a busy period for one key: one fiber that drains from the first wake until
 * the key would stay idle. The doorbell records work that needs a drain; the loop takes it after
 * each drain, and settlement checks it again, so work recorded at any point either joins this
 * busy period or starts the next one. `recheck` marks a poke that arrived while settlement was
 * reading the doorbell, and `interruptEpoch` an interrupt that silenced it meanwhile: either
 * makes settlement read again. `done` resolves joiners with this execution's exit.
 */
type Execution<E, Reason> = {
  readonly id: Event.ID
  readonly done: Deferred.Deferred<void, E>
  owner?: Fiber.Fiber<void, unknown>
  /** Set once the started hook ran and the shutdown checkpoint passed; only then may a stop interrupt it. */
  bootstrapped: boolean
  /** Registered but its fiber not forked yet (taking the engine claim is effectful), so `owner` is still unset. */
  launching: boolean
  stopping: boolean
  silenced: boolean
  interruptionReason?: Reason
  recheck: boolean
  interruptEpoch: number
}

/**
 * ```text
 *              poke (rung) | run
 *      idle ──────────────────────▶ execution (one fiber)
 *                                     drain ⟲ doorbell taken after a drain
 *                                     │ exit (settled hook runs)
 *      doorbell quiet ◀───────────────┴───────▶ doorbell rings
 *      idle, waiters get exit                  successor execution,
 *                                              waiters get this exit
 * ```
 */
export const make = <Key, E, Reason = never>(options: {
  readonly drain: (key: Key, force: boolean, continued: boolean) => Effect.Effect<void, E>
  /**
   * Runs once when a process-local busy period begins, before its first drain. An unforced start
   * must take the doorbell: return `true`, or `"silenced"` when it no longer rings. Once `live`
   * is false an interrupt overtook the start, and the doorbell belongs to it: take nothing.
   */
  readonly started?: (
    key: Key,
    force: boolean,
    live: () => boolean,
    continued: boolean,
    id: Event.ID,
  ) => Effect.Effect<Started>
  /**
   * Runs in the execution fiber for every exit of an execution that drained, including
   * interruption, after the final drain and before the execution settles (waiters resolve after
   * it completes).
   */
  readonly settled?: (key: Key, exit: Exit.Exit<void, E>, reason?: Reason) => Effect.Effect<void>
  /** Defaults to an in-memory doorbell, for callers without durable state. */
  readonly doorbell?: Doorbell<Key>
  /**
   * Silences the doorbell when nothing is left for it to drain, atomically with that check, and
   * returns whether it did. Settlement asks after a failed execution before starting a successor.
   */
  readonly silenceIdle?: (key: Key) => Effect.Effect<boolean>
  /**
   * Engine admission claims. Each execution holds one from before it is registered until it settles; a successor
   * started at settlement inherits it, so the gate never sees a gap between them. A stop request interrupts a
   * bootstrapped execution with `shutdownReason`, and the checkpoint after `started` stops one that was asked to
   * shut down before it could be interrupted, so it never reaches `drain`. An execution stopped for shutdown
   * leaves its doorbell to the next engine.
   */
  readonly claims?: EngineStop.Interface
  readonly shutdownReason?: Reason
}): Effect.Effect<Coordinator<Key, E, Reason>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const executions = new Map<Key, Execution<E, Reason>>()
    let closed = false
    const fork = yield* FiberSet.makeRuntime<never, void, never>().pipe(withoutParentSpan)
    const forkScope = yield* Effect.scope
    const claims = options.claims
    // Registered after the fiber set so scope close flips this first (finalizers run LIFO), preventing a
    // settling execution from starting a successor on a closing runtime.
    yield* Effect.addFinalizer(() => Effect.sync(() => void (closed = true)))
    const memory = new Set<Key>()
    const doorbell: Doorbell<Key> = options.doorbell ?? {
      ring: (key) => Effect.sync(() => void memory.add(key)),
      peek: (key) => Effect.sync(() => memory.has(key)),
      take: (key, live) =>
        Effect.sync(() => {
          if (!live()) return false
          return memory.delete(key)
        }),
    }

    const loop = (
      key: Key,
      execution: Execution<E, Reason>,
      force: boolean,
      continued: boolean,
    ): Effect.Effect<void, E> =>
      Effect.suspend(() => options.drain(key, force, continued)).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            if (execution.stopping) return Effect.void
            return doorbell
              .take(key, () => !execution.stopping)
              .pipe(
                Effect.flatMap((next) => {
                  // A doorbell taken just before a stop belongs to the stopped intent.
                  if (execution.stopping || !next) return Effect.void
                  // Trampoline so drains that complete synchronously cannot grow the stack.
                  return Effect.yieldNow.pipe(Effect.andThen(loop(key, execution, false, false)))
                }),
              )
          }),
        ),
      )

    const begin = (
      key: Key,
      execution: Execution<E, Reason>,
      force: boolean,
      continued: boolean,
    ): Effect.Effect<boolean> =>
      (
        options.started?.(key, force, () => !execution.stopping, continued, execution.id) ??
        Effect.succeed<Started>(undefined)
      ).pipe(
        Effect.flatMap((started): Effect.Effect<boolean> => {
          if (started === "silenced" || started === false) return Effect.succeed(false)
          if (started === true) return Effect.succeed(true)
          if (force) return Effect.succeed(true)
          return doorbell.take(key, () => !execution.stopping)
        }),
      )

    // Stops a shutdown-requested execution before its first drain; with no claims every start passes.
    const checkpoint = (execution: Execution<E, Reason>): Effect.Effect<void> =>
      claims
        ? claims.shutdownRequested.pipe(
            Effect.orDie,
            Effect.flatMap((requested) => {
              if (!requested) return Effect.sync(() => void (execution.bootstrapped = true))
              execution.stopping = true
              execution.interruptionReason = options.shutdownReason
              return Effect.interrupt
            }),
          )
        : Effect.sync(() => void (execution.bootstrapped = true))

    // Records a new execution for an idle key. Synchronous, so callers decide and register without a poke slipping
    // between; `launch` forks its fiber afterwards.
    const register = (key: Key) => {
      const execution: Execution<E, Reason> = {
        id: Event.ID.create(),
        done: Deferred.makeUnsafe<void, E>(),
        bootstrapped: false,
        launching: true,
        stopping: false,
        silenced: false,
        recheck: false,
        interruptEpoch: 0,
      }
      if (closed) {
        Deferred.doneUnsafe(execution.done, Exit.void)
        return execution
      }
      executions.set(key, execution)
      return execution
    }

    const launch = (
      key: Key,
      execution: Execution<E, Reason>,
      force: boolean,
      continued: boolean,
      reservation: EngineStop.Reservation | undefined,
    ): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (executions.get(key) !== execution) return Effect.void
        // The leading yield lets `owner` be assigned before the drain can settle, and keeps
        // failing self-waking executions from growing the stack across successor starts.
        // Drains start one tick after wake; callers observe progress through events or run.
        // An interrupt that lands before the first drain still waits for the started hook, so the
        // settled hook always sees the busy period it terminates.
        const body = Effect.uninterruptibleMask((restore) =>
          Effect.yieldNow.pipe(
            Effect.andThen(
              begin(key, execution, force, continued).pipe(
                Effect.flatMap((started) => {
                  // Silenced by an interrupt: let it land so waiters see the interrupt exit. Otherwise a
                  // stop silenced the doorbell, so joiners re-enter run after this execution settles.
                  if (!started) {
                    if (!execution.stopping) execution.silenced = true
                    return execution.stopping ? restore(Effect.void) : Effect.void
                  }
                  return restore(checkpoint(execution).pipe(Effect.andThen(loop(key, execution, force, continued)))).pipe(
                    Effect.onExit((exit) =>
                      Effect.sync(() => {
                        execution.owner = undefined
                      }).pipe(
                        Effect.andThen(options.settled?.(key, exit, execution.interruptionReason) ?? Effect.void),
                      ),
                    ),
                  )
                }),
              ),
            ),
          ),
        ).pipe(
          Effect.onExit((exit) => settle(key, execution, exit)),
          Effect.exit,
          Effect.asVoid,
        )
        if (reservation === undefined)
          return Effect.sync(() => {
            execution.owner = fork(body)
            execution.launching = false
          })
        return reservation
          .fork(
            withoutParentSpan(body),
            forkScope,
            // Fire and forget: awaiting settlement here would wait on this execution's own fiber.
            Effect.sync(() => {
              if (execution.bootstrapped) stop(key, execution, options.shutdownReason)
            }),
            // Like the unclaimed runtime fork: the execution must reach its started hook before a scope close.
            { startImmediately: true },
          )
          .pipe(
            Effect.orDie,
            Effect.map((owner) => {
              execution.owner = owner
              execution.launching = false
            }),
          )
      })

    // Retains an engine claim for a new execution: inherited inside a settling execution, fresh (and refusable by a
    // closed engine) elsewhere. Scoped, so a claim nobody launched is released.
    const retain: Effect.Effect<EngineStop.Reservation | undefined, EngineStop.RefusedError, Scope.Scope> = claims
      ? claims.retain().pipe(Effect.catchTag("EngineStop.OwnershipError", Effect.die))
      : Effect.succeed(undefined)

    // Starts an execution unless one exists for the key; returns undefined when one does. Taking the claim is
    // effectful, so the map is checked again after it.
    const start = (key: Key, force: boolean, continued = false) =>
      Effect.scoped(
        Effect.gen(function* () {
          const reservation = yield* retain
          if (executions.has(key)) return undefined
          const execution = register(key)
          yield* launch(key, execution, force, continued, reservation)
          return execution
        }),
      )

    // A doorbell that survives the execution loop (rung after the loop decided to end, or
    // during failure or interruption cleanup) starts a fresh execution for the remaining work.
    // Teardown leaves the doorbell to the next process.
    const settle = (key: Key, execution: Execution<E, Reason>, exit: Exit.Exit<void, E>) => {
      execution.owner = undefined
      const interrupted = Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)
      const teardown =
        interrupted &&
        (!execution.stopping ||
          (options.shutdownReason !== undefined && execution.interruptionReason === options.shutdownReason))
      // A failed or defective drain may already have taken the work its doorbell rang for: with nothing left to
      // drain, a successor would only publish an empty turn over the failure.
      const failed = Exit.isFailure(exit) && !Cause.hasInterrupts(exit.cause)
      const check = (): Effect.Effect<boolean> =>
        Effect.suspend(() => {
          const epoch = execution.interruptEpoch
          execution.recheck = false
          return doorbell.peek(key).pipe(
            Effect.flatMap((next) => {
              if (execution.interruptEpoch !== epoch) return check()
              if (!next && execution.recheck) return check()
              if (!next || !failed || options.silenceIdle === undefined) return Effect.succeed(next)
              return options
                .silenceIdle(key)
                .pipe(Effect.flatMap((silenced) => (silenced ? check() : Effect.succeed(next))))
            }),
          )
        })
      // A successor takes its claim from this settling execution, so the gate never sees a gap. This settling
      // claim ends after any successor holds its own and before `done` resolves: waiters resume synchronously on
      // `done`, and an idle Session must never still count as active work.
      const resolve = Effect.andThen(
        claims?.releaseCurrent ?? Effect.void,
        Effect.sync(() => Deferred.doneUnsafe(execution.done, exit)),
      )
      const finish = (): Effect.Effect<void> =>
        Effect.scoped(
          Effect.gen(function* () {
            const next = yield* (teardown ? Effect.succeed(false) : check()).pipe(
              Effect.catchCause((cause) =>
                Effect.logError("Failed to check the doorbell after an execution", cause).pipe(Effect.as(false)),
              ),
            )
            // A closed engine leaves the ringing doorbell for the next one.
            const reservation = next
              ? yield* retain.pipe(Effect.catchTag("EngineStop.RefusedError", () => Effect.succeed(null)))
              : undefined
            const successor = reservation === null ? false : next
            // Fold the final recheck and map mutation into this synchronous callback so a poke
            // cannot slip between deciding there is no successor and deleting the execution.
            const result = yield* Effect.sync(() => {
              if (closed) return { type: "closed" as const }
              if (!teardown && execution.recheck) return { type: "retry" as const }
              if (successor) return { type: "next" as const, execution: register(key) }
              executions.delete(key)
              return { type: "done" as const }
            })
            if (result.type === "retry") return yield* finish()
            if (result.type === "closed") yield* Effect.sync(() => void executions.delete(key))
            if (result.type === "next")
              yield* launch(key, result.execution, false, false, reservation === null ? undefined : reservation)
            yield* resolve
          }),
        )
      return finish()
    }

    const isActive = (key: Key) => Effect.sync(() => executions.has(key))

    const run = (
      key: Key,
      runOptions?: { readonly continued?: boolean },
    ): Effect.Effect<void, E | EngineStop.RefusedError> =>
      Effect.suspend(() => {
        const execution = executions.get(key)
        if (execution !== undefined) {
          // A stopping execution refuses joiners, and so does one whose drains already ended: its settled hook has
          // decided and reported its outcome without this caller's work. Wait it out, then run fresh, joining the
          // successor a late doorbell starts.
          if (execution.stopping || (execution.owner === undefined && !execution.launching))
            return Deferred.await(execution.done).pipe(Effect.ignoreCause, Effect.andThen(run(key, runOptions)))
          return Deferred.await(execution.done).pipe(
            Effect.flatMap(() => (execution.silenced ? run(key, runOptions) : Effect.void)),
          )
        }
        return start(key, true, runOptions?.continued).pipe(
          Effect.flatMap((created) => (created ? Deferred.await(created.done) : run(key, runOptions))),
        )
      })

    const poke = (key: Key): Effect.Effect<void> =>
      Effect.suspend(() => {
        const execution = executions.get(key)
        if (execution !== undefined) {
          execution.recheck = true
          return Effect.void
        }
        return doorbell.peek(key).pipe(
          Effect.flatMap((ringing) => {
            const current = executions.get(key)
            if (current !== undefined) {
              current.recheck = true
              return Effect.void
            }
            if (!ringing) return Effect.void
            // An execution registered while the claim was taken is poked instead.
            return start(key, false).pipe(
              Effect.flatMap((created) => (created ? Effect.void : poke(key))),
              Effect.catchTag("EngineStop.RefusedError", () => Effect.void),
            )
          }),
        )
      })

    const wake = (key: Key) => doorbell.ring(key).pipe(Effect.andThen(poke(key)))

    const stop = (key: Key, execution: Execution<E, Reason> | undefined, reason?: Reason) => {
      if (execution === undefined || executions.get(key) !== execution) return false
      // Makes a settlement reading the doorbell read it again after this silencing.
      execution.interruptEpoch++
      // Already stopping, or the settlement window: the owner exited but the settled hook has
      // not finished. The terminal outcome is already decided, so no reason attaches.
      if (execution.stopping || execution.owner === undefined) return false
      execution.stopping = true
      execution.interruptionReason = reason
      // Fire and forget: nobody benefits from waiting out cleanup here, and callers like
      // the interrupt endpoint must acknowledge immediately even when finalizers are slow.
      fork(Fiber.interrupt(execution.owner))
      return true
    }

    const interrupt = (key: Key, reason?: Reason): Effect.Effect<boolean> =>
      Effect.sync(() => {
        // Wakes recorded so far belong to the interrupted intent, even when idle or already
        // stopping. Wakes arriving during cleanup are new admissions and restart normally at settle.
        if (options.doorbell === undefined) memory.delete(key)
        return stop(key, executions.get(key), reason)
      })

    const identity = (key: Key) => executions.get(key)?.id ?? null

    const compareAndInterrupt = (key: Key, expected: Event.ID, reason?: Reason) => {
      const execution = executions.get(key)
      if (execution?.id !== expected || execution.stopping || execution.owner === undefined) return false
      if (options.doorbell === undefined) memory.delete(key)
      return stop(key, execution, reason)
    }

    // One execution's `done` already spans coalesced continuations; re-check after it
    // settles to cover a successor execution started by a late doorbell.
    const awaitIdle = (key: Key): Effect.Effect<void> =>
      Effect.suspend(() => {
        const execution = executions.get(key)
        if (execution === undefined) return Effect.void
        return Deferred.await(execution.done).pipe(Effect.ignoreCause, Effect.andThen(awaitIdle(key)))
      })

    const interruption = (key: Key) => executions.get(key)?.interruptionReason

    const draining = Effect.sync(
      () =>
        new Set(
          [...executions.entries()].flatMap(([key, execution]) =>
            execution.owner !== undefined && !execution.stopping ? [key] : [],
          ),
        ),
    )

    const activeNonStopping = Effect.sync(
      () => new Set([...executions.entries()].flatMap(([key, execution]) => (execution.stopping ? [] : [key]))),
    )

    return {
      identity,
      compareAndInterrupt,
      active: Effect.sync(() => new Set(executions.keys())),
      draining,
      activeNonStopping,
      isActive,
      run,
      wake,
      poke,
      interrupt,
      interruption,
      awaitIdle,
    }
  })
