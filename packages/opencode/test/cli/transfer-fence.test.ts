import { expect, test } from "bun:test"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"

test("transfer fence probe emits the binary protocol without initializing a session", async () => {
  await using tmp = await tmpdir()
  const entry = path.resolve(import.meta.dir, "../../src/boot.ts")
  const database = path.join(tmp.path, "probe.db")

  const result = Bun.spawnSync([process.execPath, "run", entry, "--session-transfer-fence"], {
    cwd: tmp.path,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10_000,
    env: {
      HOME: tmp.path,
      OPENCODE_TEST_HOME: tmp.path,
      OPENCODE_DB: database,
      OPENCODE_CONFIG_CONTENT: "invalid json",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
    },
  })

  expect(result.exitCode).toBe(0)
  expect(result.stdout.toString()).toBe("4\n")
  expect(result.stderr.toString()).toBe("")
  expect(await Bun.file(database).exists()).toBe(false)
})
