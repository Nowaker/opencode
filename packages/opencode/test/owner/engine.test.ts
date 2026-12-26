import { expect, test } from "bun:test"
import os from "node:os"
import { Effect } from "effect"
import { Engine } from "@/owner/engine"

const lives = (engine: Engine.Identity) => Effect.runPromise(Engine.livesElsewhere(engine))

test("another engine lives as long as the process that started it", async () => {
  const child = Bun.spawn(["sleep", "60"])
  const engine = { owner: "another engine", pid: child.pid, host: os.hostname(), startedAt: Date.now() }
  expect(await lives(engine)).toBe(true)
  expect(await lives({ ...engine, host: "another-host" })).toBe(false)
  // A process that got the number of an engine that is gone started later than that one.
  expect(await lives({ ...engine, startedAt: Date.now() - 60_000 })).toBe(false)
  child.kill()
  await child.exited
  expect(await lives(engine)).toBe(false)
})

test("an engine is not another one to itself", async () => {
  expect(await lives(Engine.self())).toBe(false)
})
