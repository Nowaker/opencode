import { expect, test } from "bun:test"
import { chmod, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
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

test("an engine whose start `ps` does not tell is not taken for gone", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ps-"))
  const before = process.env.PATH
  const child = Bun.spawn(["sleep", "60"])
  try {
    await Bun.write(path.join(dir, "ps"), "#!/bin/sh\nexit 1\n")
    await chmod(path.join(dir, "ps"), 0o755)
    process.env.PATH = `${dir}:${before}`
    const engine = { owner: "another engine", pid: child.pid, host: os.hostname(), startedAt: Date.now() }
    expect(await lives(engine)).toBeUndefined()
    child.kill()
    await child.exited
    expect(await lives(engine)).toBe(false)
  } finally {
    process.env.PATH = before
    child.kill()
    await rm(dir, { recursive: true, force: true })
  }
})

test("an engine is not another one to itself", async () => {
  expect(await lives(Engine.self())).toBe(false)
})
