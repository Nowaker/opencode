import { describe, expect } from "bun:test"
import { Effect, Exit, Queue, Scheduler } from "effect"
import { it } from "../lib/effect"

// Fixed in effect 4.0.0-rc.118 (Effect-TS/effect#8472 for takers, #8412 for offers), and in
// patches/effect@4.0.0-beta.83.patch until then. Every Stream.merge waits on such a queue: a command's output stopped
// arriving, and its call hung until its time limit.
describe("a queue's taker", () => {
  const takers: ReadonlyArray<readonly [string, (queue: Queue.Queue<number>) => Effect.Effect<unknown>, unknown]> = [
    ["take", Queue.take, 1],
    ["takeN", (queue) => Queue.takeN(queue, 1), [1]],
    ["takeAll", Queue.takeAll, [1]],
    ["takeBetween", (queue) => Queue.takeBetween(queue, 1, 5), [1]],
    ["peek", Queue.peek, 1],
  ]
  for (const [name, receive, received] of takers)
    it.effect(`${name} sees a message offered while it yields between looking and waiting`, () =>
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<number>()
        // With 8 operations before a yield, this many end the taker's turn right after it found the queue empty.
        const padding = Array.from({ length: 5 }).reduce<Effect.Effect<void>>((pad) => Effect.andThen(pad, Effect.void), Effect.void)
        const taker = yield* Effect.forkDetach(Effect.andThen(padding, receive(queue)))
        yield* Effect.forkDetach(Queue.offer(queue, 1))
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow
        expect(taker.pollUnsafe()).toEqual(Exit.succeed(received))
        yield* Queue.shutdown(queue)
      }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 8)),
    )

  it.effect("still waits for as many messages as it asked for", () =>
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<number>()
      yield* Queue.offer(queue, 1)
      const taker = yield* Effect.forkDetach(Queue.takeN(queue, 3))
      for (let i = 0; i < 20; i++) yield* Effect.yieldNow
      expect(taker.pollUnsafe()).toBeUndefined()
      yield* Queue.offerAll(queue, [2, 3])
      for (let i = 0; i < 20; i++) yield* Effect.yieldNow
      expect(taker.pollUnsafe()).toEqual(Exit.succeed([1, 2, 3]))
    }),
  )
})

describe("a queue's offer", () => {
  const offers: ReadonlyArray<readonly [string, (queue: Queue.Queue<number>) => Effect.Effect<unknown>]> = [
    ["offer", (queue) => Queue.offer(queue, 2)],
    ["offerAll", (queue) => Queue.offerAll(queue, [2])],
  ]
  for (const [name, send] of offers)
    for (const capacity of [0, 1])
      it.effect(`${name} reaches a taker that came while it yields between looking and waiting, with room for ${capacity}`, () =>
        Effect.gen(function* () {
          const stuck: number[] = []
          // One of these ends the offer's turn right after it found the queue full.
          for (let ops = 0; ops < 8; ops++) {
            const queue = yield* Queue.bounded<number>(capacity)
            if (capacity > 0) yield* Queue.offer(queue, 1)
            const padding = Array.from({ length: ops }).reduce<Effect.Effect<void>>((pad) => Effect.andThen(pad, Effect.void), Effect.void)
            yield* Effect.forkDetach(Effect.andThen(padding, send(queue)))
            const taker = yield* Effect.forkDetach(Effect.forEach(Array.from({ length: capacity + 1 }), () => Queue.take(queue)))
            for (let i = 0; i < 40; i++) yield* Effect.yieldNow
            const exit = taker.pollUnsafe()
            if (exit) expect(exit).toEqual(Exit.succeed(capacity > 0 ? [1, 2] : [2]))
            if (!exit) stuck.push(ops)
            yield* Queue.shutdown(queue)
          }
          expect(stuck).toEqual([])
        }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 8)),
      )
})
