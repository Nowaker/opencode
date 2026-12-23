import { expect, test } from "bun:test"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"

test("text no prompt claimed in time goes to the next empty prompt that mounts, once and marked expired", async () => {
  await using tmp = await tmpdir()
  const result = path.join(tmp.path, "claims.json")
  const output: string[] = []
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "../fixture/instant-unclaimed.ts"), result], {
    cwd: path.join(import.meta.dir, "../.."),
    env: {
      ...process.env,
      PWD: undefined,
      TERM: "xterm-256color",
      XDG_CACHE_HOME: tmp.path,
      XDG_CONFIG_HOME: tmp.path,
      XDG_DATA_HOME: tmp.path,
      XDG_STATE_HOME: tmp.path,
    },
    terminal: { cols: 100, rows: 30, data: (_terminal, data) => void output.push(Buffer.from(data).toString()) },
  })
  try {
    expect(await child.exited, output.join("")).toBe(0)
    const claims = await Bun.file(result).json()
    expect(claims.active).toBe(false)
    expect(claims.occupied).toBeUndefined()
    expect(claims.first).toMatchObject({ text: "typed too early", caret: 15, expired: { sessionID: null }, queued: {} })
    expect(claims.second).toBeUndefined()
  } finally {
    child.kill()
    child.terminal?.close()
  }
}, 30_000)
