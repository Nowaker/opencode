export * as DatabaseTransaction from "./transaction"

import { EffectDrizzleSqlite } from "@opencode-ai/effect-drizzle-sqlite"
import { Cause, Clock, Context, Effect, Exit, Option } from "effect"
import { isSqlError, type SqlError } from "effect/unstable/sql/SqlError"
import type { Database } from "./database"
import { SqliteFailure } from "./sqlite-error"
import { TransactionDiagnostic } from "./transaction-diagnostic"

const PostCommit = Context.Reference<Array<Effect.Effect<void>> | undefined>("opencode/DatabaseTransaction.PostCommit", {
  defaultValue: () => undefined,
})

// Set while a transaction below retries a busy BEGIN in Effect. bun:sqlite and node:sqlite wait out busy_timeout on the
// calling thread, so a BEGIN that waited for another process's write lock held the event loop for up to 5 s per try
// (m4max: `begin immediate` blocks of 4-26 s mid-step). Such a BEGIN fails at once instead, and the retry sleeps.
const RetriesBusyBegin = Context.Reference<boolean>("opencode/DatabaseTransaction.RetriesBusyBegin", {
  defaultValue: () => false,
})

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

/** Defer observer effects until the whole batch commits; rollback drops them. */
export const batch = <A, E, R>(db: Database.Interface["db"], work: Effect.Effect<A, E, R>) =>
  batchWith(db, work, false)

export const boundedBatch = <A, E, R>(db: Database.Interface["db"], work: Effect.Effect<A, E, R>) =>
  batchWith(db, work, true)

const batchWith = <A, E, R>(db: Database.Interface["db"], work: Effect.Effect<A, E, R>, preventYield: boolean) =>
  Effect.suspend(() => {
    const pending: Array<Effect.Effect<void>> = []
    return immediateWith(db, () => work.pipe(Effect.provideService(PostCommit, pending)), {
      afterCommit: () => Effect.forEach(pending, afterCommit, { discard: true }),
      preventYield,
    })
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
        // A BEGIN that fails at once is retried about as often as SQLite's own busy handler polls (up to every 100 ms).
        function acquire(last?: SqlError, delay = 10): Effect.Effect<A, E | SqlError, R> {
          return Effect.gen(function* () {
            yield* restore(Effect.void)
            if (last && (yield* Clock.currentTimeMillis) - started >= 60_000) return yield* Effect.fail(last)
            let entered = false
            attempts++
            return yield* db
              .transaction(
                () =>
                  Effect.gen(function* () {
                    // Mark entry before constructing user work: neither thrown construction nor commit can be retried.
                    yield* Effect.sync(() => {
                      entered = true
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
                Effect.catch((error) => {
                  if (entered || nested || !isSqlError(error) || !SqliteFailure.parse(error)?.retryAcquisition)
                    return Effect.fail(error)
                  return Effect.gen(function* () {
                    const remaining = 60_000 - ((yield* Clock.currentTimeMillis) - started)
                    if (remaining <= 0) return yield* Effect.fail(error)
                    yield* restore(Effect.sleep(Math.min(delay, remaining)))
                    return yield* acquire(error, Math.min(delay * 2, 100))
                  })
                }),
              )
          })
        }
        return yield* Effect.gen(function* () {
          const value = yield* acquire()
          if (afterCommit) {
            phase = "after_commit"
            yield* Effect.suspend(() => afterCommit(value))
          }
          return value
        }).pipe(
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
