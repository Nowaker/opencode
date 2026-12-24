import { describe, expect, test } from "bun:test"
import { Effect, Fiber } from "effect"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { OwnerQuiescence } from "@/owner/quiescence"
import { runDeadline } from "@/session/run-state"

const SECOND = 1000
const MINUTE = 60 * SECOND

// When a wait that began at `started` ends if the writer never comes free.
const givesUp = (deadline: DatabaseTransaction.Deadline, started: number) => {
  for (let now = started; ; now += SECOND) if (now >= deadline.until(started, now)) return now
}

describe("a run's wait for SQLite's writer", () => {
  test("lasts ten minutes, and the writes that close a run which gave up share one more", () => {
    const deadline = runDeadline(() => false)
    const gaveUp = givesUp(deadline, 0)
    expect(gaveUp).toBe(10 * MINUTE)
    const second = givesUp(deadline, gaveUp)
    expect(second).toBe(gaveUp + MINUTE)
    expect(givesUp(deadline, second)).toBe(second + 5 * SECOND)
  })

  test("is ten minutes again for a run that survived giving up and got the writer since", () => {
    const deadline = runDeadline(() => false)
    const gaveUp = givesUp(deadline, 0)
    deadline.acquired?.()
    for (const started of [gaveUp + SECOND, gaveUp + 2 * MINUTE, gaveUp + 30 * MINUTE])
      expect(deadline.until(started, started + 30 * SECOND)).toBe(started + 10 * MINUTE)
  })

  test("outlasts a 30 s hold more than a minute after a give-up, though nothing was written in between", () => {
    const deadline = runDeadline(() => false)
    const started = givesUp(deadline, 0) + MINUTE + SECOND
    expect(deadline.until(started, started + 30 * SECOND)).toBe(started + 10 * MINUTE)
  })

  test("is one shared minute once the run was stopped, whatever is written meanwhile", () => {
    let isStopped = false
    const deadline = runDeadline(() => isStopped)
    expect(deadline.until(0, 2 * MINUTE)).toBe(10 * MINUTE)
    isStopped = true
    const stopped = 3 * MINUTE
    expect(deadline.until(0, stopped)).toBe(stopped + MINUTE)
    deadline.acquired?.()
    expect(deadline.until(stopped + 30 * SECOND, stopped + 40 * SECOND)).toBe(stopped + MINUTE)
  })

  test("is not inherited by work that outlives the run", () =>
    Effect.gen(function* () {
      const inside = yield* OwnerQuiescence.fork(DatabaseTransaction.Deadline.use((deadline) => Effect.succeed(deadline))).pipe(
        Effect.flatMap(Fiber.join),
        Effect.provideService(DatabaseTransaction.Deadline, runDeadline(() => true)),
      )
      expect(inside.until(0, 5 * MINUTE)).toBe(10 * MINUTE)
      const outside = yield* OwnerQuiescence.fork(DatabaseTransaction.Deadline.use((deadline) => Effect.succeed(deadline))).pipe(
        Effect.flatMap(Fiber.join),
      )
      expect(outside.until(0, 0)).toBe(MINUTE)
    }).pipe(Effect.runPromise))
})
