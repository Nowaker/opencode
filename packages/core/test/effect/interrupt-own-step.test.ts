import { describe, expect } from "bun:test"
import { Deferred, Effect, Fiber, Scheduler } from "effect"
import { it } from "../lib/effect"

// Fixed in effect 4.0.0, and in patches/effect@4.0.0-beta.83.patch until then. A step that wakes whoever then interrupts
// its own fiber took one entry off the stack that the cleanup had just begun to use. A `yield*` there gave undefined
// without running its effect: a write read no sequence number, and the whole transaction failed.
describe("a fiber interrupted from inside its own step", () => {
  const cleanups: Record<string, (cleanup: Effect.Effect<void>) => (body: Effect.Effect<void>) => Effect.Effect<void>> = {
    onInterrupt: (cleanup) => Effect.onInterrupt(() => cleanup),
    ensuring: (cleanup) => Effect.ensuring(cleanup),
    "a scope's finalizer": (cleanup) => (body) =>
      Effect.scoped(Effect.acquireRelease(Effect.void, () => cleanup).pipe(Effect.andThen(body))),
  }
  for (const [name, withCleanup] of Object.entries(cleanups))
    for (const waits of ["yields on its own", "is made to yield"] as const)
      it.effect(`runs every step of ${name} that ${waits}`, () =>
        Effect.gen(function* () {
          const seen: unknown[] = []
          const cleanup = Effect.gen(function* () {
            for (let i = 0; i < 20; i++) {
              if (waits === "yields on its own") yield* Effect.yieldNow
              seen.push(yield* Effect.sync(() => i))
            }
          }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, waits === "is made to yield" ? 12 : 2048))
          const begun = yield* Deferred.make<void>()
          const after: string[] = []
          const fiber = yield* Deferred.succeed(begun, undefined).pipe(
            Effect.andThen(Effect.sync(() => after.push("went on"))),
            Effect.andThen(Effect.never),
            withCleanup(cleanup),
            Effect.forkChild,
          )
          yield* Deferred.await(begun)
          yield* Fiber.interrupt(fiber)
          expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => i))
          expect(after).toEqual([])
        }),
      )
})
