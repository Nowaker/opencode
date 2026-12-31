import { describe, expect } from "bun:test"
import { Deferred, Effect, Fiber } from "effect"
import type { SessionAbort } from "../../src/session/abort"
import { SessionID } from "../../src/session/schema"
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
      const question = { tool_background: { tools: { question: { after: 5 } } } }
      expect(ToolBackground.times(question, { id: "question", background: false })).toBeUndefined()
    }),
  )

  it.effect("a call is titled by its description, or the first text it was given", () =>
    Effect.sync(() => {
      expect(ToolBackground.titleOf({ url: "https://example.com", format: "text" })).toBe("https://example.com")
      expect(ToolBackground.titleOf({ prompt: "Read all of it", description: "Read  the\ndocs" })).toBe("Read the docs")
      expect(ToolBackground.titleOf({ limit: 5, all: true })).toBe('{"limit":5,"all":true}')
    }),
  )

  it.effect("a stop holds for the calls of its turn until the next one begins, also for one that moves late", () =>
    Effect.sync(() => {
      const session = SessionID.make("ses_marks")
      const other = SessionID.make("ses_marks_other")
      const run = (at?: number): SessionAbort.State => (at === undefined ? {} : { canceled: { at, endsTurn: true } })
      ToolBackground.beginTurn(session)
      // A pause split the turn, so the call moved in an earlier run than the one that is stopped.
      ToolBackground.noteMoved("job_split", session, run())
      ToolBackground.noteMoved("job_next", session, run())
      ToolBackground.noteMoved("job_other", other, run())
      ToolBackground.stopTurn(session)
      expect(ToolBackground.noteEnded("job_split")).toBe(true)
      expect(ToolBackground.noteEnded("job_other")).toBe(false)

      // The stop itself moves this one.
      const canceled = run(Date.now() + 1)
      ToolBackground.noteMoved("job_late", session, canceled)
      expect(ToolBackground.noteEnded("job_late")).toBe(true)

      ToolBackground.beginTurn(session)
      expect(ToolBackground.noteEnded("job_next")).toBe(false)
      // The canceled run still ends while the next turn runs already.
      ToolBackground.noteMoved("job_overlap", session, run(0))
      expect(ToolBackground.noteEnded("job_overlap")).toBe(false)
      expect(ToolBackground.noteEnded("job_overlap")).toBe(false)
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
