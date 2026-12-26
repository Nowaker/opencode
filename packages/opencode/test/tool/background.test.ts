import { describe, expect } from "bun:test"
import { Deferred, Effect, Fiber } from "effect"
import { ToolBackground } from "../../src/tool/background"
import { it } from "../lib/effect"

describe("tool.background", () => {
  it.effect("an entry for the tool wins over what it declares, and a time it leaves out is the general one", () =>
    Effect.sync(() => {
      const times = (settings: Parameters<typeof ToolBackground.times>[0]["tool_background"], background?: false) =>
        ToolBackground.times({ tool_background: settings }, { id: "slow", background })
      expect(times(undefined)).toBeUndefined()
      expect(times({})).toEqual({ after_message: 10_000, after: 60_000 })
      expect(times({}, false)).toBeUndefined()
      expect(times({ after_message: 1, after: false })).toEqual({ after_message: 1, after: false })
      expect(times({ after: 5, tools: { slow: { after_message: 2 } } }, false)).toEqual({ after_message: 2, after: 5 })
      expect(times({ tools: { slow: false } })).toBeUndefined()
      expect(times({ tools: { other: false } })).toEqual({ after_message: 10_000, after: 60_000 })
    }),
  )

  it.live("the clock counts only while the call executes", () =>
    Effect.gen(function* () {
      const clock = ToolBackground.makeClock()
      // Waiting for a file snapshot, before the call executes, starts nothing.
      yield* clock.hold(Effect.void)
      expect(clock.running()).toBe(false)
      clock.start()
      const answered = yield* Deferred.make<void>()
      const held = yield* clock.hold(clock.hold(Deferred.await(answered))).pipe(Effect.forkChild({ startImmediately: true }))
      const reached = yield* clock.reached(0).pipe(Effect.forkChild({ startImmediately: true }))
      expect(clock.running()).toBe(false)
      expect(reached.pollUnsafe()).toBeUndefined()
      yield* Deferred.succeed(answered, undefined)
      yield* Fiber.join(held)
      expect(clock.running()).toBe(true)
      yield* Fiber.join(reached)
    }),
  )
})
