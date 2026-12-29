import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { Global } from "@opencode-ai/core/global"

describe("global paths", () => {
  test("tmp path is under the system temp directory", () => {
    expect(Global.Path.tmp).toBe(path.join(os.tmpdir(), "opencode"))
    expect(Global.make().tmp).toBe(Global.Path.tmp)
  })

  test.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("without a TMPDIR of its own a process gets a private one", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-global-"))
    const script = `const { Global } = await import(${JSON.stringify(path.join(import.meta.dir, "../src/global.ts"))}); console.log(JSON.stringify([Global.Path.tmp, process.env.TMPDIR]))`
    const run = (env: Record<string, string>) =>
      JSON.parse(Bun.spawnSync([process.execPath, "-e", script], { env: { PATH: process.env.PATH ?? "", HOME: home, ...env } }).stdout.toString())
    try {
      const root = path.join(home, ".cache/vibeterm-tmp")
      for (const env of [{}, { TMPDIR: "/tmp" }, { TMPDIR: "/var/tmp" }] as Record<string, string>[]) expect(run(env)).toEqual([path.join(root, "opencode"), root])
      expect((await fs.stat(root)).mode & 0o777).toBe(0o700)
      const chosen = path.join(home, "project/.vibeterm/tmp")
      expect(run({ TMPDIR: chosen })).toEqual([path.join(chosen, "opencode"), chosen])
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  })

  test("tmp path is created on module load", async () => {
    expect((await fs.stat(Global.Path.tmp)).isDirectory()).toBe(true)
  })
})
