import { expect, test } from "bun:test"
import { chmod, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Engine } from "@/owner/engine"

const lives = (engine: Engine.Identity) => Effect.runPromise(Engine.livesElsewhere(engine))

/** Another engine, whose process is `pid`. */
const engineOf = (pid: number, startedAt = Date.now()): Engine.Identity => {
  const boot = Engine.bootOf(pid)
  return { owner: "another engine", pid, host: os.hostname(), startedAt, ...(boot && { boot }) }
}

test("another engine lives as long as the process that started it", async () => {
  const child = Bun.spawn(["sleep", "60"])
  const engine = engineOf(child.pid)
  expect(await lives(engine)).toBe(true)
  expect(await lives({ ...engine, host: "another-host" })).toBe(false)
  child.kill()
  await child.exited
  expect(await lives(engine)).toBe(false)
})

test.skipIf(process.platform === "linux")("a process that got the number of an engine that is gone started later", async () => {
  const child = Bun.spawn(["sleep", "60"])
  expect(await lives(engineOf(child.pid, Date.now() - 60_000))).toBe(false)
  child.kill()
  await child.exited
})

test.skipIf(process.platform !== "linux")("on Linux the clock does not decide whether an engine lives", async () => {
  const child = Bun.spawn(["sleep", "60"])
  const boot = Engine.bootOf(child.pid)
  if (!boot) throw new Error("the kernel did not tell when the process started")
  const engine = engineOf(child.pid)
  // The clock was set by minutes since the engine stored its start.
  for (const minutes of [-10, 10]) expect(await lives({ ...engine, startedAt: engine.startedAt + minutes * 60_000 })).toBe(true)
  // Another process has the number now, in this boot or in another one.
  expect(await lives({ ...engine, boot: { ...boot, startTicks: boot.startTicks - 1 } })).toBe(false)
  expect(await lives({ ...engine, boot: { ...boot, id: "another boot" } })).toBe(false)
  // A mark from before it named the boot.
  const { boot: _, ...old } = engine
  expect(await lives(old)).toBeUndefined()
  child.kill()
  await child.exited
  expect(await lives(old)).toBe(false)
})

test.skipIf(process.platform === "linux")("an engine whose start `ps` does not tell is not taken for gone", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ps-"))
  const before = process.env.PATH
  const child = Bun.spawn(["sleep", "60"])
  try {
    await Bun.write(path.join(dir, "ps"), "#!/bin/sh\nexit 1\n")
    await chmod(path.join(dir, "ps"), 0o755)
    process.env.PATH = `${dir}:${before}`
    const engine = engineOf(child.pid)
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
  expect(Engine.self().boot).toEqual(Engine.bootOf(process.pid))
})
