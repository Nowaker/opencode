import { expect, spyOn, test } from "bun:test"
import { watch } from "node:fs"
import { rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { InstantPrompt } from "../../src/instant"
import { transfer, type StartupDraft } from "../../src/instant/startup-draft"
import { tmpdir } from "../fixture/fixture"
import { sessionID, typed, whileRunning } from "../fixture/prompt-submission"

const offer: StartupDraft = {
  version: 1, handoffID: "startup-handoff", phase: "offer", revision: 1, sessionID,
  text: "A draft to send ", caret: 16, draftID: "startup-draft", submit: false,
}

async function publish(directory: string, draft: StartupDraft) {
  const receipt = "startup-draft.receipt.json"
  const result = Promise.withResolvers<unknown>()
  const watcher = watch(directory, { persistent: false }, (_event, name) => {
    if (name !== receipt) return
    void Bun.file(path.join(directory, receipt)).json().then((value) => {
      if (value.phase === draft.phase && value.revision === draft.revision) result.resolve(value.status)
    }, result.reject)
  })
  const timeout = setTimeout(() => result.reject(new Error(`no ${draft.phase} receipt`)), 2_000)
  try {
    const temp = path.join(directory, ".request")
    await writeFile(temp, JSON.stringify(draft), { mode: 0o600 })
    await rename(temp, path.join(directory, "startup-draft.request.json"))
    return await result.promise
  } finally {
    clearTimeout(timeout)
    watcher.close()
  }
}

test.each([
  { scenario: "late disarmed commit", submit: false, again: false, undo: false },
  { scenario: "late armed commit and second Enter", submit: true, again: true, undo: false },
  { scenario: "edit and undo, then explicit re-arm", submit: true, again: false, undo: true },
])("mounted draft dispatches once: $scenario", async ({ submit, again, undo }) => {
  await using tmp = await tmpdir()
  const state = transfer(tmp.path, sessionID)
  const claim = spyOn(InstantPrompt, "claimDraft").mockImplementation((target) => target === sessionID ? state : undefined)
  try {
    await whileRunning({}, async (rig) => {
      expect(await publish(tmp.path, offer)).toBe("accepted")
      expect(rig.api.prompt.read().input).toBe(offer.text)
      const beforeAdmission = Promise.withResolvers<void>()
      const scheduled = Promise.withResolvers<void>()
      const sleep = Bun.sleep
      const deferred = spyOn(Bun, "sleep").mockImplementation((duration) => {
        if (duration !== 0) return sleep(duration)
        scheduled.resolve()
        return beforeAdmission.promise
      })
      try {
        rig.input.pressEnter()
        await scheduled.promise
        const status = await publish(tmp.path, { ...offer, phase: "commit", revision: 2, submit })
        if (again) rig.input.pressEnter()
        if (undo) {
          rig.input.pressKey("x")
          expect(rig.api.prompt.read().input).toBe(`${offer.text}x`)
          await rig.advance(0)
          rig.input.pressKey("z", { ctrl: true })
          expect(rig.api.prompt.read().input).toBe(offer.text)
        }
        expect(rig.prompts).toHaveLength(0)
        beforeAdmission.resolve()
        if (undo) {
          await rig.advance(0)
          expect(rig.api.prompt.snapshot().busy).toBe(false)
          expect(rig.prompts).toHaveLength(0)
          rig.input.pressEnter()
        }
        const post = await rig.post()
        expect(typed(post.sent)?.text).toBe(offer.text)
        expect(rig.prompts).toHaveLength(1)
        expect(status).toBe("conflict")
      } finally {
        beforeAdmission.resolve()
        deferred.mockRestore()
      }
    })
  } finally {
    claim.mockRestore()
  }
})

test("Enter pressed on the instant screen sends the prompt once the TUI has taken over", async () => {
  const selection = { agent: "build", providerID: "test", modelID: "model", variant: undefined }
  const text = "typed before the TUI loaded"
  const claims = [{ screen: true, text, caret: text.length, placeholder: 0, queued: { selection }, revision: 1, homeBottomRows: 3 }]
  const claim = spyOn(InstantPrompt, "claim").mockImplementation((target) => (target ? claims.shift() : undefined))
  try {
    await whileRunning({ home: true }, async (rig) => {
      const post = await rig.post()
      expect(typed(post.sent)?.text).toBe(text)
      expect(rig.prompts).toHaveLength(1)
    })
  } finally {
    claim.mockRestore()
  }
})
