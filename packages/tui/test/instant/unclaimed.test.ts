import { expect, test } from "bun:test"
import path from "node:path"
import { InstantPrompt } from "../../src/instant"
import { tmpdir } from "../fixture/fixture"

async function claims(scenario: { args: string[]; expire: boolean; targets: { sessionID: string | null; occupied?: boolean; latest?: string }[] }) {
  await using tmp = await tmpdir()
  const result = path.join(tmp.path, "claims.json")
  const output: string[] = []
  const child = Bun.spawn(
    [process.execPath, path.join(import.meta.dir, "../fixture/instant-unclaimed.ts"), result, JSON.stringify(scenario)],
    {
      cwd: path.join(import.meta.dir, "../.."),
      env: {
        ...process.env,
        PWD: undefined,
        TERM: "xterm-256color",
        VIBETERM_STARTUP_DRAFT_DIR: undefined,
        VIBETERM_INSTANT_DRAFT_CHECKPOINT_MODULE: undefined,
        XDG_CACHE_HOME: tmp.path,
        XDG_CONFIG_HOME: tmp.path,
        XDG_DATA_HOME: tmp.path,
        XDG_STATE_HOME: tmp.path,
      },
      terminal: { cols: 100, rows: 30, data: (_terminal, data) => void output.push(Buffer.from(data).toString()) },
    },
  )
  try {
    expect(await child.exited, output.join("")).toBe(0)
    return await Bun.file(result).json()
  } finally {
    child.kill()
    child.terminal?.close()
  }
}

const text = "typed too early"

test("text no prompt claimed in time goes to the next empty prompt that mounts, once and marked expired", async () => {
  const other = { sessionID: "ses_other" }
  const result = await claims({ args: [], expire: true, targets: [{ ...other, occupied: true }, other, other] })
  expect(result).toMatchObject({ active: false, notified: 1 })
  expect(result.claims).toEqual([null, expect.objectContaining({ text, caret: 15, expired: { sessionID: null }, queued: expect.anything() }), null])
}, 30_000)

test("text typed for a session is not queued on the home screen when that session does not open", async () => {
  const result = await claims({ args: ["-s", "ses_gone"], expire: false, targets: [{ sessionID: null }] })
  expect(result.claims).toEqual([expect.objectContaining({ text, expired: { sessionID: "ses_gone" } })])
}, 30_000)

test("text typed for a session stays queued in that session", async () => {
  const result = await claims({ args: ["-s", "ses_a"], expire: false, targets: [{ sessionID: "ses_a" }] })
  expect(result.claims[0]).toMatchObject({ text, queued: {} })
  expect(result.claims[0].expired).toBeUndefined()
}, 30_000)

test("with --continue the text waits past every other prompt for the latest session", async () => {
  const targets = [
    { sessionID: InstantPrompt.ContinuePlaceholder },
    { sessionID: null },
    { sessionID: "ses_opened_from_outside" },
    { sessionID: "ses_latest", latest: "ses_latest" },
  ]
  const result = await claims({ args: ["-c"], expire: false, targets })
  expect(result.claims.slice(0, 3)).toEqual([null, null, null])
  expect(result.claims[3]).toMatchObject({ text, queued: {} })
  expect(result.claims[3].expired).toBeUndefined()
}, 30_000)

test("with --continue the Enter is not carried out in a session that replaces the latest one", async () => {
  const targets = [{ sessionID: InstantPrompt.ContinuePlaceholder }, { sessionID: "ses_other", latest: "ses_latest" }]
  const result = await claims({ args: ["-c"], expire: false, targets })
  expect(result.claims[0]).toBeNull()
  expect(result.claims[1]).toMatchObject({ text, expired: { sessionID: "ses_latest" } })
}, 30_000)
