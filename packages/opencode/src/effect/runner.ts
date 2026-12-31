import { Cause, Context, Deferred, Effect, Exit, Fiber, Latch, Schema, Scope, SynchronizedRef } from "effect"
import { OwnerQuiescence } from "@/owner/quiescence"
import type { MessageID } from "@/session/schema"

export interface Runner<A, E = never> {
  readonly state: State<A, E>
  readonly busy: boolean
  readonly ensureRunning: (work: Effect.Effect<A, E>, again?: () => boolean) => Effect.Effect<A, E>
  readonly startShell: (work: Effect.Effect<A, E>, ready?: Latch.Latch) => Effect.Effect<A, E | Busy>
  readonly exactTarget: () => ExactTarget | null
  readonly claimExact: (target: ExactTarget, checkDeadline: () => boolean, beforeInterrupt?: () => void) => ExactClaim
  readonly cancel: Effect.Effect<void>
  /**
   * Asks `beforeInterrupt` under the lock that starts and ends runs, and tells it whether another run waits for this one to
   * end. `false` leaves the run alone. With `keepWaiting` only this one is canceled, and the other starts as it ends.
   */
  readonly cancelWith: (
    beforeInterrupt: (waits: boolean) => void | false,
    options?: { readonly keepWaiting?: boolean },
  ) => Effect.Effect<void>
}

export class Cancelled extends Schema.TaggedErrorClass<Cancelled>()("RunnerCancelled", {}) {}
export class Busy extends Schema.TaggedErrorClass<Busy>()("RunnerBusy", {}) {}

export interface ExactTarget {
  readonly ownerGeneration: string
  readonly admissionID: string
  readonly messageID: MessageID
}

export type ClaimedRun = () => void

type ExactClaim = { readonly kind: "claimed"; readonly value: ClaimedRun | null } | { readonly kind: "expired" }

interface InputSelection {
  readonly advance: (reset?: boolean) => Effect.Effect<void>
  readonly select: (messageID: MessageID, reset?: boolean) => void
  readonly selecting: () => boolean
  readonly selected: (messageID: MessageID) => boolean
  /** The run's callers get its result even when it goes again; `rerun` makes it go again with no caller asking. */
  readonly finishBeforeRerun: (rerun: boolean) => void
}

export const CurrentInput = Context.Reference<InputSelection | undefined>("~opencode/Runner/CurrentInput", {
  defaultValue: () => undefined,
})

type Selection =
  | { readonly kind: "selecting"; readonly previous?: ExactTarget }
  | { readonly kind: "selected"; readonly target: ExactTarget }
  | { readonly kind: "claiming"; readonly ready: Latch.Latch }
  | { readonly kind: "claimed" }
  | { readonly kind: "closed" }

// A fiber may serve several successive inputs. Selection and exact claim update this per-fiber cell synchronously;
// the claim must not wait on the runner lock (which can span effects) while holding SQLite's writer reservation.
function makeInputSelection() {
  const cell: { value: Selection; aborted?: true; finishBeforeRerun: boolean; rerun: boolean } =
    { value: { kind: "selecting" }, finishBeforeRerun: false, rerun: false }
  const advance = (reset = false): Effect.Effect<void> =>
    Effect.suspend(() => {
      const current = cell.value
      switch (current.kind) {
        case "claiming":
          return current.ready.await.pipe(Effect.andThen(advance(reset)))
        case "claimed":
        case "closed":
          return Effect.interrupt
        case "selected":
        case "selecting": {
          const previous = current.kind === "selected" ? current.target : current.previous
          cell.value = { kind: "selecting", previous: reset ? undefined : previous }
          return Effect.void
        }
      }
    })
  const select = (messageID: MessageID, reset = false) => {
    const current = cell.value
    if (current.kind !== "selecting") return
    const target =
      !reset && current.previous?.messageID === messageID
        ? current.previous
        : { ownerGeneration, admissionID: crypto.randomUUID(), messageID }
    cell.value = { kind: "selected", target }
  }
  const selecting = () => cell.value.kind === "selecting"
  const selected = (messageID: MessageID) => cell.value.kind === "selected" && cell.value.target.messageID === messageID
  const finishBeforeRerun = (rerun: boolean) => {
    cell.finishBeforeRerun = true
    cell.rerun = rerun
  }
  return { cell, advance, select, selecting, selected, finishBeforeRerun }
}

const ownerGeneration = crypto.randomUUID()

interface Joined<A, E> {
  readonly unread: () => boolean
  // The run whose result the caller gets, once that is known.
  readonly destination: Deferred.Deferred<Deferred.Deferred<A, E | Cancelled>>
}

interface RunHandle<A, E> {
  readonly selection: ReturnType<typeof makeInputSelection>["cell"]
  readonly id: number
  readonly done: Deferred.Deferred<A, E | Cancelled>
  readonly fiber: Fiber.Fiber<A, E>
  // Callers that joined this run. Any whose check holds when the run succeeds runs the work again.
  readonly again: readonly Joined<A, E>[]
  // The run of callers that came after this one was claimed (`claimExact`), which reads nothing any more. It starts as
  // soon as this one has ended.
  readonly next?: PendingHandle<A, E>
}

interface ShellHandle<A, E> {
  id: number
  cancelled: Deferred.Deferred<void>
  ready?: Latch.Latch
  fiber: Fiber.Fiber<A, E>
}

interface PendingHandle<A, E> {
  id: number
  done: Deferred.Deferred<A, E | Cancelled>
  work: Effect.Effect<A, E>
  // As for a running run. One that waits can still end without reading what a joined caller brought: a Stop had come first.
  again: readonly Joined<A, E>[]
}

export type State<A, E> =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Running"; readonly run: RunHandle<A, E> }
  | { readonly _tag: "Shell"; readonly shell: ShellHandle<A, E> }
  | { readonly _tag: "ShellThenRun"; readonly shell: ShellHandle<A, E>; readonly run: PendingHandle<A, E> }

export const make = <A, E = never>(
  scope: Scope.Scope,
  opts?: {
    onIdle?: Effect.Effect<void>
    onBusy?: Effect.Effect<void>
    onInterrupt?: Effect.Effect<A, E>
    prepare?: (work: Effect.Effect<A, E>) => Effect.Effect<A, E>
  },
): Runner<A, E> => {
  const ref = SynchronizedRef.makeUnsafe<State<A, E>>({ _tag: "Idle" })
  const idle = opts?.onIdle ?? Effect.void
  const onBusy = opts?.onBusy ?? Effect.void
  const onInterrupt = opts?.onInterrupt
  let ids = 0

  const state = () => SynchronizedRef.getUnsafe(ref)
  const next = () => {
    ids += 1
    return ids
  }

  const complete = (done: Deferred.Deferred<A, E | Cancelled>, exit: Exit.Exit<A, E>) =>
    Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
      ? Deferred.fail(done, new Cancelled()).pipe(Effect.asVoid)
      : Deferred.done(done, exit).pipe(Effect.asVoid)

  const awaitDone = (done: Deferred.Deferred<A, E | Cancelled>) =>
    Deferred.await(done).pipe(Effect.catchTag("RunnerCancelled", (e) => onInterrupt ?? Effect.die(e)))

  const idleIfCurrent = () =>
    SynchronizedRef.modify(ref, (st) => [st._tag === "Idle" ? idle : Effect.void, st] as const).pipe(Effect.flatten)

  const closeInput = (selection: RunHandle<A, E>["selection"]): Effect.Effect<void> =>
    Effect.suspend(() => {
      const current = selection.value
      if (current.kind === "claiming") return current.ready.await.pipe(Effect.andThen(closeInput(selection)))
      selection.value = { kind: "closed" }
      return Effect.void
    })

  /*
   * A caller joins a running run when it has new input for it, and the run reads that input only if it has not
   * yet made its last read. One that already has would end without it, so the run's joined checks are asked under
   * the state lock as it succeeds: if any still holds, the same work runs again for the same callers. A caller
   * arriving after this decision finds the runner idle and starts a run of its own.
   */
  const finishRun = (
    id: number,
    done: Deferred.Deferred<A, E | Cancelled>,
    work: Effect.Effect<A, E>,
    selection: RunHandle<A, E>["selection"],
    exit: Exit.Exit<A, E>,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* closeInput(selection)
      yield* SynchronizedRef.modifyEffect(
        ref,
        Effect.fnUntraced(function* (st) {
          const current = st._tag === "Running" && st.run.id === id
          if (current && st.run.next) {
            const { work, done: waiting, again } = st.run.next
            const run = yield* startRun(work, waiting)
            for (const entry of st.run.again) yield* Deferred.succeed(entry.destination, done)
            return [complete(done, exit), { _tag: "Running", run: { ...run, again } }] as const
          }
          if (current) {
            const joined = st.run.again.map((entry) => ({ ...entry, reopen: Exit.isSuccess(exit) && entry.unread() }))
            if ((selection.rerun && Exit.isSuccess(exit)) || joined.some((entry) => entry.reopen)) {
              const next = selection.finishBeforeRerun ? yield* Deferred.make<A, E | Cancelled>() : done
              const run = yield* startRun(work, next)
              for (const entry of joined) yield* Deferred.succeed(entry.destination, entry.reopen ? next : done)
              return [selection.finishBeforeRerun ? complete(done, exit) : Effect.void, { _tag: "Running", run } as const] as const
            }
            for (const entry of joined) yield* Deferred.succeed(entry.destination, done)
          }
          return [
            Effect.gen(function* () {
              if (current) yield* idle
              yield* complete(done, exit)
            }),
            current ? ({ _tag: "Idle" } as const) : st,
          ] as const
        }),
      ).pipe(Effect.flatten)
    })

  const startRun = (
    work: Effect.Effect<A, E>,
    done: Deferred.Deferred<A, E | Cancelled>,
  ): Effect.Effect<RunHandle<A, E>> =>
    Effect.gen(function* () {
      const id = next()
      const input = makeInputSelection()
      const fiber = yield* (opts?.prepare?.(work) ?? work).pipe(
        Effect.provideService(CurrentInput, input),
        Effect.onExit((exit) => finishRun(id, done, work, input.cell, exit)),
        (work) => OwnerQuiescence.fork(work, scope, false, true),
      )
      return { id, done, fiber, again: [], selection: input.cell } satisfies RunHandle<A, E>
    })

  const finishShell = (id: number) =>
    SynchronizedRef.modifyEffect(
      ref,
      Effect.fnUntraced(function* (st) {
        if (st._tag === "Shell" && st.shell.id === id) {
          return [idle, { _tag: "Idle" }] as const
        }
        if (st._tag === "ShellThenRun" && st.shell.id === id) {
          const run = yield* startRun(st.run.work, st.run.done)
          return [Effect.void, { _tag: "Running", run: { ...run, again: st.run.again } }] as const
        }
        return [Effect.void, st] as const
      }),
    ).pipe(Effect.flatten)

  const stopShell = (shell: ShellHandle<A, E>) =>
    Effect.gen(function* () {
      if (shell.ready) yield* shell.ready.await.pipe(Effect.exit, Effect.asVoid)
      yield* Deferred.succeed(shell.cancelled, undefined).pipe(Effect.asVoid)
      yield* Fiber.interrupt(shell.fiber)
    })

  const pending = (work: Effect.Effect<A, E>) =>
    Effect.map(Deferred.make<A, E | Cancelled>(), (done): PendingHandle<A, E> => ({ id: next(), done, work, again: [] }))

  const join = Effect.fnUntraced(function* <
    Run extends { readonly done: Deferred.Deferred<A, E | Cancelled>; readonly again: readonly Joined<A, E>[] },
  >(run: Run, again?: () => boolean) {
    if (!again) return [awaitDone(run.done), run] as const
    const destination = yield* Deferred.make<Deferred.Deferred<A, E | Cancelled>>()
    return [
      Deferred.await(destination).pipe(Effect.flatMap(awaitDone)),
      { ...run, again: [...run.again, { unread: again, destination }] },
    ] as const
  })

  // For callers that joined a run which was canceled: they end as those that started it do.
  const cancelRun = (run: Pick<RunHandle<A, E>, "done" | "again">) =>
    Deferred.fail(run.done, new Cancelled()).pipe(
      Effect.andThen(Effect.forEach(run.again, (entry) => Deferred.succeed(entry.destination, run.done), { discard: true })),
    )

  const ensureRunning = (work: Effect.Effect<A, E>, again?: () => boolean) =>
    SynchronizedRef.modifyEffect(
      ref,
      Effect.fnUntraced(function* (st) {
        switch (st._tag) {
          case "Running": {
            if (st.run.selection.aborted) {
              if (!st.run.next) {
                const next = yield* pending(work)
                return [awaitDone(next.done), { _tag: "Running", run: { ...st.run, next } }] as const
              }
              const [caller, next] = yield* join(st.run.next, again)
              return [caller, { _tag: "Running", run: { ...st.run, next } }] as const
            }
            const [caller, run] = yield* join(st.run, again)
            return [caller, { _tag: "Running", run }] as const
          }
          case "ShellThenRun": {
            const [caller, run] = yield* join(st.run, again)
            return [caller, { ...st, run }] as const
          }
          case "Shell": {
            const run = yield* pending(work)
            return [awaitDone(run.done), { _tag: "ShellThenRun", shell: st.shell, run }] as const
          }
          case "Idle": {
            const done = yield* Deferred.make<A, E | Cancelled>()
            const run = yield* startRun(work, done)
            return [awaitDone(done), { _tag: "Running", run }] as const
          }
        }
      }),
    ).pipe(Effect.flatten)

  const startShell = (work: Effect.Effect<A, E>, ready?: Latch.Latch): Effect.Effect<A, E | Busy> =>
    SynchronizedRef.modifyEffect(
      ref,
      Effect.fnUntraced(function* (st) {
        if (st._tag !== "Idle") {
          const reject: Effect.Effect<A, E | Busy> = Effect.fail(new Busy())
          return [reject, st] as const
        }
        yield* onBusy
        const id = next()
        const cancelled = yield* Deferred.make<void>()
        const fiber = yield* (opts?.prepare?.(work) ?? work).pipe(Effect.ensuring(finishShell(id)), (work) =>
          OwnerQuiescence.fork(work, undefined, false, true),
        )
        const shell = { id, cancelled, ready, fiber } satisfies ShellHandle<A, E>
        return [
          Effect.gen(function* () {
            const exit = yield* Fiber.await(fiber)
            if (Exit.isSuccess(exit)) return exit.value
            if (
              Cause.hasInterruptsOnly(exit.cause) ||
              ((yield* Deferred.isDone(cancelled)) && Cause.hasInterrupts(exit.cause) && !Cause.hasDies(exit.cause))
            ) {
              if (onInterrupt) return yield* onInterrupt
              return yield* Effect.die(new Cancelled())
            }
            return yield* Effect.failCause(exit.cause)
          }),
          { _tag: "Shell", shell },
        ] as const
      }),
    ).pipe(Effect.flatten)

  const exactTarget = () => {
    const st = state()
    if (st._tag !== "Running") return null
    const current = st.run.selection.value
    return current.kind === "selected" ? current.target : null
  }

  const claimExact: Runner<A, E>["claimExact"] = (target, checkDeadline, beforeInterrupt) => {
    const st = state()
    if (st._tag !== "Running") return { kind: "claimed", value: null }
    const run = st.run
    const selected = run.selection.value
    if (
      selected.kind !== "selected" ||
      selected.target.ownerGeneration !== target.ownerGeneration ||
      selected.target.admissionID !== target.admissionID ||
      selected.target.messageID !== target.messageID
    )
      return { kind: "claimed", value: null }

    const reservation = { kind: "claiming", ready: Latch.makeUnsafe() } as const
    if (!checkDeadline()) return { kind: "expired" }
    beforeInterrupt?.()
    run.selection.value = reservation
    run.selection.aborted = true
    return {
      kind: "claimed",
      value: () => {
        if (run.selection.value !== reservation) return
        run.selection.value = { kind: "claimed" }
        run.fiber.interruptUnsafe()
        reservation.ready.openUnsafe()
      },
    }
  }

  const cancelWith: Runner<A, E>["cancelWith"] = (beforeInterrupt, options) =>
    SynchronizedRef.modify(ref, (st) => {
      const waits = st._tag === "ShellThenRun" || (st._tag === "Running" && st.run.next !== undefined)
      if (st._tag !== "Idle" && beforeInterrupt(waits) === false) return [Effect.void, st] as const
      // `finishRun` and `finishShell` find the other run in the state and start it.
      if (waits && options?.keepWaiting)
        return [st._tag === "Running" ? Fiber.interrupt(st.run.fiber) : stopShell(st.shell), st] as const
      switch (st._tag) {
        case "Idle":
          return [Effect.void, st] as const
        case "Running": {
          const selection = st.run.selection.value
          if (selection.kind === "selected" || selection.kind === "selecting") st.run.selection.value = { kind: "closed" }
          return [
            Effect.gen(function* () {
              // The run that waits has not begun, so its callers need not wait for this one to end.
              if (st.run.next) yield* cancelRun(st.run.next)
              yield* Fiber.interrupt(st.run.fiber)
              yield* cancelRun(st.run)
              yield* idleIfCurrent()
            }),
            { _tag: "Idle" } as const,
          ] as const
        }
        case "Shell":
          return [
            Effect.gen(function* () {
              yield* stopShell(st.shell)
              yield* idleIfCurrent()
            }),
            { _tag: "Idle" } as const,
          ] as const
        case "ShellThenRun":
          return [
            Effect.gen(function* () {
              yield* stopShell(st.shell)
              yield* cancelRun(st.run)
              yield* idleIfCurrent()
            }),
            { _tag: "Idle" } as const,
          ] as const
      }
    }).pipe(Effect.flatten)

  return {
    get state() {
      return state()
    },
    get busy() {
      return state()._tag !== "Idle"
    },
    ensureRunning,
    startShell,
    exactTarget,
    claimExact,
    cancel: cancelWith(() => {}),
    cancelWith,
  }
}

export * as Runner from "./runner"
