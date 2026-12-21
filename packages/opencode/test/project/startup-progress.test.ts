import { expect, test } from "bun:test"
import { Effect, Exit } from "effect"
import { StartupProgress } from "@/project/startup-progress"

test("emits paired foreground spans with outcomes, excluding background directories and late completions", async () => {
  const previous = process.env.OPENCODE_STARTUP_PROGRESS
  const events: StartupProgress.Progress[] = []
  const emit = (event: StartupProgress.Progress) => events.push(event)
  const trace = (() => {
    try {
      for (const disabled of [undefined, "0"]) {
        if (disabled === undefined) delete process.env.OPENCODE_STARTUP_PROGRESS
        else process.env.OPENCODE_STARTUP_PROGRESS = disabled
        StartupProgress.configure("foreground", emit)
        expect(StartupProgress.forDirectory("foreground")).toBeUndefined()
      }
      process.env.OPENCODE_STARTUP_PROGRESS = "1"
      StartupProgress.configure("foreground", emit)
      expect(StartupProgress.forDirectory("background")).toBeUndefined()
      return StartupProgress.forDirectory("foreground")
    } finally {
      process.env.OPENCODE_STARTUP_PROGRESS = "0"
      StartupProgress.configure("foreground", emit)
      if (previous === undefined) delete process.env.OPENCODE_STARTUP_PROGRESS
      else process.env.OPENCODE_STARTUP_PROGRESS = previous
    }
  })()
  if (!trace) throw new TypeError("Foreground tracing did not activate")

  const value = await Effect.runPromise(Effect.succeed(42).pipe(StartupProgress.track(trace, "Read configuration")))
  const failure = await Effect.runPromiseExit(
    Effect.fail("private error").pipe(StartupProgress.track(trace, "Initialize plugins")),
  )
  const interrupted = await Effect.runPromiseExit(
    Effect.interrupt.pipe(StartupProgress.track(trace, "Load external plugins")),
  )
  const late = trace.start("Import external plugin 2")
  trace.close()
  late?.("ok")
  expect(trace.start("Import external plugin 3")).toBeUndefined()

  expect(value).toBe(42)
  expect(failure).toEqual(Exit.fail("private error"))
  expect(Exit.isFailure(interrupted)).toBe(true)
  expect(events.map((event) => (event.phase === "start" ? "start" : event.outcome))).toEqual([
    "start", "ok", "start", "error", "start", "interrupted", "start", "interrupted",
  ])
  const starts = events.filter((event) => event.phase === "start")
  const ends = events.filter((event) => event.phase === "end")
  expect(new Set(starts.map((event) => event.id)).size).toBe(4)
  for (const [index, end] of ends.entries()) {
    const start = starts[index]
    if (!start) throw new TypeError("End without corresponding start")
    expect(end).toEqual({
      id: start.id,
      label: start.label,
      phase: "end",
      at: end.at,
      durationMs: end.at - start.at,
      outcome: end.outcome,
    })
    expect(start.id).toMatch(/^worker-/)
    expect(start.at).toBeGreaterThanOrEqual(performance.timeOrigin)
    expect(end.durationMs).toBeGreaterThanOrEqual(0)
  }
})
