export * as DatabaseTransaction from "./transaction"

import { EffectDrizzleSqlite } from "@opencode-ai/effect-drizzle-sqlite"
import { Cause, Clock, Context, Effect, Exit, Option, Random } from "effect"
import { isSqlError, type SqlError } from "effect/unstable/sql/SqlError"
import type { Database } from "./database"
import { SqliteFailure } from "./sqlite-error"
import { TransactionDiagnostic } from "./transaction-diagnostic"

const PostCommit = Context.Reference<Array<Effect.Effect<void>> | undefined>("opencode/DatabaseTransaction.PostCommit", {
  defaultValue: () => undefined,
})

const Undo = Context.Reference<Array<() => void> | undefined>("opencode/DatabaseTransaction.Undo", {
  defaultValue: () => undefined,
})

// Set while a transaction below retries a busy BEGIN in Effect. bun:sqlite and node:sqlite wait out busy_timeout on the
// calling thread, so a BEGIN that waited for another process's write lock held the event loop for up to 5 s per try
// (m4max: `begin immediate` blocks of 4-26 s mid-step). Such a BEGIN fails at once instead, and the retry sleeps.
const RetriesBusyBegin = Context.Reference<boolean>("opencode/DatabaseTransaction.RetriesBusyBegin", {
  defaultValue: () => false,
})

const DEFAULT_WAIT_MS = 60_000
const PATIENT_WAIT_MS = 10 * 60_000

/*
 * How long a transaction waits for SQLite's writer. A refused BEGIN has written nothing: waiting longer never loses or
 * repeats work, it only keeps the caller, so requests keep the short default and a running turn does not.
 */
export interface Deadline {
  /** When a wait that began at `started` ends. Asked again before every retry, so a caller can cut a wait short. */
  readonly until: (started: number, now: number) => number
  /** Runs whenever a transaction of the caller got the writer. */
  readonly acquired?: () => void
  /** For work the caller forks to outlive it; the caller's own deadline when absent. */
  readonly detached?: Deadline
}
export const standard: Deadline = { until: (started) => started + DEFAULT_WAIT_MS }
export const Deadline = Context.Reference<Deadline>("opencode/DatabaseTransaction.Deadline", {
  defaultValue: () => standard,
})
export const patient: Deadline = { until: (started) => started + PATIENT_WAIT_MS }

/*
 * How long a refused BEGIN sleeps before the next one: a random few milliseconds. A connection that writes back to back
 * holds the writer over 95% of the time and leaves it free for a millisecond or two (mini, 2026-12-22: a starting
 * engine's plugin, in holds of 0.5-0.9 s). Waiters polling every 100 ms missed those gaps for 60 s and their turns
 * died. The jitter keeps many waiters from polling in step.
 *
 * Every refused BEGIN costs CPU, and each waiting write polls by itself. One still waiting after a minute is more likely
 * behind a writer that is stuck than unlucky, so it polls less often from then on.
 */
const RETRY_MS = { min: 2, max: 8 }
const LONG_WAIT_RETRY_MS = { min: 10, max: 40 }

/** Between the transactions of a long write: longer than a waiting BEGIN sleeps, so every waiter gets a free writer. */
export const leaveWriterFree = Effect.sleep(10)

const waitObservers = new Set<(context: Context.Context<never>) => () => void>()

/** `observer` runs when a transaction starts to wait for the writer, and what it returns when that wait is over. */
export function observeWait(observer: (context: Context.Context<never>) => () => void) {
  waitObservers.add(observer)
  return () => {
    waitObservers.delete(observer)
  }
}

/** Runs a driver's `statement` so that a retried transaction's BEGIN never waits on busy_timeout. */
export function withoutBusyWait<T>(
  context: Context.Context<never>,
  query: string,
  connection: { readonly busyTimeout: () => number; readonly exec: (sql: string) => unknown },
  statement: () => T,
): T {
  if (!Context.get(context, RetriesBusyBegin) || !/^\s*begin\s+(immediate|exclusive)\b/i.test(query)) return statement()
  const timeout = connection.busyTimeout()
  connection.exec("PRAGMA busy_timeout = 0")
  try {
    return statement()
  } finally {
    connection.exec(`PRAGMA busy_timeout = ${timeout}`)
  }
}

export const afterCommit = (work: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const pending = yield* PostCommit
    if (!pending) return yield* work
    pending.push(work)
  })

/**
 * For memory that has to change with the open transaction: `undo` runs if that one, or one around it, does not commit. It
 * knows only the transactions of `batch` and `boundedBatch`. In any other one, and outside of all, `undo` never runs.
 */
export const onRollback = (undo: () => void) => Effect.map(Undo, (pending) => void pending?.push(undo))

/** Defer observer effects until the whole batch commits; rollback drops them. */
export const batch = <A, E, R>(db: Database.Interface["db"], work: Effect.Effect<A, E, R>) =>
  batchWith(db, work, false)

export const boundedBatch = <A, E, R>(db: Database.Interface["db"], work: Effect.Effect<A, E, R>) =>
  batchWith(db, work, true)

const batchWith = <A, E, R>(db: Database.Interface["db"], work: Effect.Effect<A, E, R>, preventYield: boolean) =>
  Effect.flatMap(Undo, (outer) => {
    const pending: Array<Effect.Effect<void>> = []
    let undos: Array<() => void> = []
    return immediateWith(
      db,
      () => work.pipe(Effect.provideService(PostCommit, pending), Effect.provideService(Undo, undos)),
      {
        afterCommit: () => {
          outer?.push(...undos)
          undos = []
          return Effect.forEach(pending, afterCommit, { discard: true })
        },
        preventYield,
      },
    ).pipe(Effect.ensuring(Effect.suspend(() => Effect.forEach(undos.reverse(), (undo) =>
      Effect.sync(undo).pipe(Effect.catchDefect((defect) => Effect.logError("change not taken back after a rollback", defect))),
    { discard: true }))))
  })

export function immediate<A, E, R, E2 = never, R2 = never>(
  db: Database.Interface["db"],
  body: () => Effect.Effect<A, E, R>,
  afterCommit?: (value: A) => Effect.Effect<void, E2, R2>,
): Effect.Effect<A, E | E2 | SqlError, R | R2> {
  return immediateWith(db, body, { afterCommit })
}

function immediateWith<A, E, R, E2 = never, R2 = never>(
  db: Database.Interface["db"],
  body: () => Effect.Effect<A, E, R>,
  options: { readonly afterCommit?: (value: A) => Effect.Effect<void, E2, R2>; readonly preventYield?: boolean },
): Effect.Effect<A, E | E2 | SqlError, R | R2> {
  const { afterCommit, preventYield } = options
  return Effect.suspend(() =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const nested = Option.isSome(yield* Effect.serviceOption(db.$client.transactionService))
        const started = yield* Clock.currentTimeMillis
        const context = yield* Effect.context<never>()
        const deadline = Context.get(context, Deadline)
        let waiting: Array<() => void> | undefined
        let reported = false
        const waited = () => {
          for (const done of waiting ?? []) done()
          waiting = []
        }
        let attempts = 0
        let phase: TransactionDiagnostic.Details["phase"] = "acquire"
        let bodyOutcome: TransactionDiagnostic.Details["bodyOutcome"]
        const bodyErrors = new Set<SqlError>()
        function errors(cause: Cause.Cause<unknown>) {
          return cause.reasons.flatMap((reason) => {
            switch (reason._tag) {
              case "Fail": {
                const failure = SqliteFailure.unwrap(reason.error)
                return failure ? [failure] : []
              }
              case "Die": {
                const failure = SqliteFailure.unwrap(reason.defect)
                return failure ? [failure] : []
              }
              case "Interrupt":
                return []
            }
          })
        }
        // One BEGIN: the transaction's result, or the refusal of a BEGIN that found the writer taken.
        function attempt() {
          let entered = false
          attempts++
          return db
            .transaction(
              () =>
                Effect.gen(function* () {
                  // Mark entry before constructing user work: neither thrown construction nor commit can be retried.
                  yield* Effect.sync(() => {
                    entered = true
                    waited()
                    deadline.acquired?.()
                  })
                  return yield* Effect.suspend(body).pipe(
                    Effect.onExit((exit) =>
                      Effect.sync(() => {
                        bodyOutcome = Exit.isSuccess(exit) ? "success" : "failure"
                        if (Exit.isFailure(exit)) {
                          for (const error of errors(exit.cause)) bodyErrors.add(error)
                        }
                        phase = "finalize"
                      }),
                    ),
                  )
                }),
              { behavior: "immediate" },
            )
            .pipe(
              (transaction) =>
                preventYield
                  ? Effect.provideService(transaction, EffectDrizzleSqlite.PreventTransactionYield, true)
                  : transaction,
              Effect.provideService(RetriesBusyBegin, !nested),
              Effect.map((value) => ({ value })),
              Effect.catch((error) =>
                entered || nested || !isSqlError(error) || !SqliteFailure.parse(error)?.retryAcquisition
                  ? Effect.fail(error)
                  : Effect.succeed({ refused: error }),
              ),
            )
        }
        // A loop, not recursion: a patient wait makes tens of thousands of attempts.
        const acquire = Effect.gen(function* () {
          while (true) {
            yield* restore(Effect.void)
            const result = yield* attempt()
            if ("value" in result) return result.value
            const now = yield* Clock.currentTimeMillis
            const remaining = deadline.until(started, now) - now
            if (remaining <= 0) return yield* Effect.fail(result.refused)
            waiting ??= Array.from(waitObservers, (observer) => observer(context))
            if (!reported && now - started >= DEFAULT_WAIT_MS) {
              reported = true
              yield* Effect.logWarning("still waiting for the sqlite writer", {
                attempts,
                elapsedMs: now - started,
                remainingMs: remaining,
              })
            }
            const retry = now - started < DEFAULT_WAIT_MS ? RETRY_MS : LONG_WAIT_RETRY_MS
            yield* restore(Effect.sleep(Math.min(yield* Random.nextIntBetween(retry.min, retry.max), remaining)))
            // No BEGIN starts at or past the deadline.
            const woke = yield* Clock.currentTimeMillis
            if (woke >= deadline.until(started, woke)) return yield* Effect.fail(result.refused)
          }
        })
        return yield* Effect.gen(function* () {
          const value = yield* acquire
          if (afterCommit) {
            phase = "after_commit"
            yield* Effect.suspend(() => afterCommit(value))
          }
          return value
        }).pipe(
          Effect.ensuring(Effect.sync(waited)),
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              const elapsedMs = (yield* Clock.currentTimeMillis) - started
              for (const error of errors(cause)) {
                const origin = bodyErrors.has(error) ? "body" : phase
                TransactionDiagnostic.record(error, {
                  phase: origin,
                  ...(origin === "finalize" && bodyOutcome ? { bodyOutcome } : {}),
                  nested,
                  attempts,
                  elapsedMs,
                })
              }
              return yield* Effect.failCause(cause)
            }),
          ),
        )
      }),
    ),
  )
}
