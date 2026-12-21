import { expect, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { tmpdir } from "../../test/fixture/fixture"
import { InstantSession } from "./session"

const init: InstantSession.Init = {
  screen: true,
  config: { instantPrompt: true, earlyInput: true, keybinds: {}, mouse: true },
  cwd: "/work", home: "/home/user", version: "1.0.0", placeholder: 0,
}

function journal(file: string) {
  return {
    saveDraft: (state: { text: string; caret: number; selection?: { start: number; end: number }; draftId?: string }) =>
      writeFileSync(file, JSON.stringify(state)),
    read: () => JSON.parse(readFileSync(file, "utf8")),
  }
}

test("edits reach the checkpoint before mount, without an armed Enter", async () => {
  await using tmp = await tmpdir()
  const disk = journal(path.join(tmp.path, "checkpoint"))
  const early = InstantSession.create(init, undefined, disk)
  expect(disk.read).toThrow()

  early.input(Buffer.from("first\r"))

  expect(early.queued).toBeDefined()
  expect(disk.read()).toEqual({ text: "first", caret: 5 })
})

test("the successor checkpoints explicit clearing with the adopted draft ID", async () => {
  await using tmp = await tmpdir()
  const disk = journal(path.join(tmp.path, "checkpoint"))
  const early = InstantSession.create(init, undefined, disk)
  expect(early.adopt({
    version: 1, handoffID: "handoff", phase: "offer", revision: 0, sessionID: "ses_target",
    text: "old", caret: 3, draftID: "existing", submit: false,
  })).toBe("accepted")
  expect(disk.read()).toEqual({ text: "old", caret: 3, draftId: "existing" })
  const gap = InstantSession.create(init, early.state(), disk)

  gap.input(Buffer.from("\x7f\x7f\x7f"))

  expect(disk.read()).toEqual({ text: "", caret: 0, draftId: "existing" })
})
