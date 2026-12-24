import { expect } from "bun:test"
import { Cause, Clock, Deferred, Duration, Effect, Exit, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { LockTimeoutError, SqlError } from "effect/unstable/sql/SqlError"
import { Database } from "../src/database/database"
import { DatabaseTransaction } from "../src/database/transaction"
import { TransactionDiagnostic } from "../src/database/transaction-diagnostic"
import { testEffect } from "./lib/effect"
import { transactionClient } from "./fixture/transaction-client"

const it = testEffect(Database.layerFromPath(":memory:"))
const busy = () => new SqlError({ reason: new LockTimeoutError({ cause: { code: "SQLITE_BUSY", errno: 5 } }) })

it.effect("retries every few milliseconds with jitter and returns the last original error at the deadline", () =>
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const errors: SqlError[] = []
    const waits: number[] = []
    const started: number[] = []
    const clock = yield* Clock.Clock
    const wrapped = yield* transactionClient(db, () =>
      Effect.gen(function* () {
        started.push(yield* Clock.currentTimeMillis)
        const error = busy()
        errors.push(error)
        return yield* Effect.fail(error)
      }),
    )
    const fiber = yield* DatabaseTransaction.immediate(wrapped, () => Effect.die("body must not run")).pipe(
      Effect.provideService(Clock.Clock, {
        ...clock,
        sleep: (duration) => {
          waits.push(Duration.toMillis(duration))
          return clock.sleep(duration)
        },
      }),
      Effect.forkScoped,
    )
    yield* TestClock.adjust(60_000)
    const exit = yield* Fiber.await(fiber)
    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toBe(errors.at(-1))
    // A connection that writes back to back leaves the writer free for a millisecond or two at a time; the last wait
    // is cut to the time left.
    expect(Math.max(...waits)).toBeLessThanOrEqual(8)
    expect(Math.min(...waits.slice(0, -1))).toBeGreaterThanOrEqual(2)
    expect(new Set(waits.slice(0, -1)).size).toBeGreaterThan(3)
    expect(waits.reduce((sum, wait) => sum + wait, 0)).toBe(60_000)
    expect(started.every((time) => time < 60_000)).toBe(true)
    expect(started).toHaveLength(waits.length)
    const terminal = errors.at(-1)
    expect(TransactionDiagnostic.get(terminal)).toMatchObject({
      phase: "acquire",
      nested: false,
      attempts: started.length,
      elapsedMs: 60_000,
      nativeCode: "SQLITE_BUSY",
    })
  }),
  30_000,
)

it.effect("clamps the final sleep to the time left after acquisition", () =>
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const error = busy()
    const began = yield* Deferred.make<void>()
    const finish = yield* Deferred.make<void>()
    const clock = yield* Clock.Clock
    const waits: number[] = []
    let attempts = 0
    const wrapped = yield* transactionClient(db, () =>
      Effect.gen(function* () {
        attempts++
        yield* Deferred.succeed(began, undefined)
        yield* Deferred.await(finish)
        return yield* Effect.fail(error)
      }),
    )
    const fiber = yield* DatabaseTransaction.immediate(wrapped, () => Effect.void).pipe(
      Effect.provideService(Clock.Clock, {
        ...clock,
        sleep: (duration) => {
          waits.push(Duration.toMillis(duration))
          return clock.sleep(duration)
        },
      }),
      Effect.forkScoped,
    )
    yield* Deferred.await(began)
    yield* TestClock.adjust(59_995)
    yield* Deferred.succeed(finish, undefined)
    yield* TestClock.adjust(5)
    const exit = yield* Fiber.await(fiber)
    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toBe(error)
    // The jitter may split the 5 ms that are left, but never sleeps past them.
    expect(waits.reduce((sum, wait) => sum + wait, 0)).toBe(5)
    expect(attempts).toBe(waits.length)
  }),
)

it.effect("counts native acquisition time toward the budget and starts no attempt at the deadline", () =>
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const error = busy()
    const began = yield* Deferred.make<void>()
    const finish = yield* Deferred.make<void>()
    let attempts = 0
    const wrapped = yield* transactionClient(db, () =>
      Effect.gen(function* () {
        attempts++
        yield* Deferred.succeed(began, undefined)
        yield* Deferred.await(finish)
        return yield* Effect.fail(error)
      }),
    )
    const fiber = yield* DatabaseTransaction.immediate(wrapped, () => Effect.void).pipe(Effect.forkScoped)
    yield* Deferred.await(began)
    yield* TestClock.adjust(60_000)
    yield* Deferred.succeed(finish, undefined)
    const exit = yield* Fiber.await(fiber)
    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toBe(error)
    expect(attempts).toBe(1)
  }),
)

it.effect("allocates entry and deadline state per execution of the same effect", () =>
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    let begins = 0
    let calls = 0
    const wrapped = yield* transactionClient(db, (statement) => {
      if (statement !== "begin immediate") return Effect.void
      begins++
      return begins === 2 ? Effect.fail(busy()) : Effect.void
    })
    const operation = DatabaseTransaction.immediate(wrapped, () => Effect.sync(() => ++calls))
    const result = yield* Effect.gen(function* () {
      return [yield* operation, yield* operation]
    }).pipe(Effect.forkScoped)
    yield* TestClock.adjust(50)
    expect(yield* Fiber.join(result)).toEqual([1, 2])
    expect(begins).toBe(3)
  }),
)

it.effect("a caller's own deadline outlasts the default one, and a late acquisition runs the body once", () =>
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    yield* db.run("create table late (x integer)")
    let held = true
    const wrapped = yield* transactionClient(db, (statement) =>
      held && statement === "begin immediate" ? Effect.fail(busy()) : Effect.void,
    )
    const waits: string[] = []
    const stop = DatabaseTransaction.observeWait(() => {
      waits.push("open")
      return () => waits.push("closed")
    })
    yield* Effect.addFinalizer(() => Effect.sync(stop))
    let bodies = 0
    const fiber = yield* DatabaseTransaction.immediate(wrapped, () =>
      Effect.sync(() => bodies++).pipe(Effect.andThen(wrapped.run("insert into late (x) values (1)"))),
    ).pipe(
      Effect.provideService(DatabaseTransaction.Deadline, DatabaseTransaction.patient),
      Effect.forkScoped,
    )
    yield* TestClock.adjust(300_000)
    expect(fiber.pollUnsafe()).toBeUndefined()
    expect(bodies).toBe(0)
    expect(waits).toEqual(["open"])
    held = false
    yield* TestClock.adjust(40)
    yield* Fiber.join(fiber)
    expect(bodies).toBe(1)
    expect(waits).toEqual(["open", "closed"])
    expect(yield* db.all("select x from late")).toEqual([{ x: 1 }])
  }),
  60_000,
)

it.effect("a patient wait ends after ten minutes, and at once when interrupted", () =>
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const wrapped = yield* transactionClient(db, () => Effect.fail(busy()))
    let open = 0
    const stop = DatabaseTransaction.observeWait(() => {
      open++
      return () => open--
    })
    yield* Effect.addFinalizer(() => Effect.sync(stop))
    const clock = yield* Clock.Clock
    const waits: { readonly at: number; readonly ms: number }[] = []
    const wait = DatabaseTransaction.immediate(wrapped, () => Effect.die("body must not run")).pipe(
      Effect.provideService(DatabaseTransaction.Deadline, DatabaseTransaction.patient),
      Effect.provideService(Clock.Clock, {
        ...clock,
        sleep: (duration) => {
          waits.push({ at: clock.currentTimeMillisUnsafe(), ms: Duration.toMillis(duration) })
          return clock.sleep(duration)
        },
      }),
    )
    const stuck = yield* wait.pipe(Effect.forkScoped)
    const stopped = yield* wait.pipe(Effect.forkScoped)
    yield* TestClock.adjust(30_000)
    expect(open).toBe(2)
    yield* Fiber.interrupt(stopped)
    expect(open).toBe(1)
    yield* TestClock.adjust(569_000)
    expect(stuck.pollUnsafe()).toBeUndefined()
    yield* TestClock.adjust(1_000)
    const exit = yield* Fiber.await(stuck)
    expect(Exit.isFailure(exit) ? TransactionDiagnostic.get(Cause.squash(exit.cause)) : undefined).toMatchObject({
      phase: "acquire",
      nativeCode: "SQLITE_BUSY",
    })
    expect(open).toBe(0)
    // Waiting costs less once the first minute has passed.
    const late = waits.filter((item) => item.at >= 60_000 && item.at < 599_000)
    expect(Math.max(...waits.filter((item) => item.at < 60_000).map((item) => item.ms))).toBeLessThanOrEqual(8)
    expect(Math.min(...late.map((item) => item.ms))).toBeGreaterThanOrEqual(10)
    expect(Math.max(...late.map((item) => item.ms))).toBeLessThanOrEqual(40)
  }),
  60_000,
)
