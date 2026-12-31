import { expect, setDefaultTimeout, spyOn, test } from "bun:test"
import { EventEmitter } from "node:events"
import fs, { existsSync } from "node:fs"
import { readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { InstantPrompt } from "../../src/instant"
import { InstantKeys } from "../../src/instant/keys"
import { TuiLayout } from "../../src/layout"
import { transfer, type StartupDraft } from "../../src/instant/startup-draft"
import { tmpdir } from "../fixture/fixture"
import { notFound, otherSession, session, sessionID, stored, storedInfo, storedText, typed, WAIT_MS, whileRunning } from "../fixture/prompt-submission"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const offer: StartupDraft = {
  version: 1, handoffID: "startup-handoff", phase: "offer", revision: 1, sessionID,
  text: "A draft to send ", caret: 16, draftID: "startup-draft", submit: false,
}

// Vibeterm's side: it renames the request into place, then reads the receipt until it answers that request.
async function publish(directory: string, draft: StartupDraft) {
  const temp = path.join(directory, ".request")
  await writeFile(temp, JSON.stringify(draft), { mode: 0o600 })
  await rename(temp, path.join(directory, "startup-draft.request.json"))
  const receipt = path.join(directory, "startup-draft.receipt.json")
  const deadline = performance.now() + WAIT_MS
  while (performance.now() < deadline) {
    const value = existsSync(receipt) ? JSON.parse(await readFile(receipt, "utf8")) : undefined
    if (value?.phase === draft.phase && value.revision === draft.revision) return value.status
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error(`no ${draft.phase} receipt`)
}

type StartupRig = Parameters<Parameters<typeof handedOver>[1]>[0]

test.each([
  { scenario: "Enter after an unarmed commit", submit: false, again: false, undo: false },
  { scenario: "armed commit and second Enter", submit: true, again: true, undo: false },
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
        expect(await publish(tmp.path, { ...offer, phase: "commit", revision: 2, submit })).toBe("accepted")
        if (!submit) rig.input.pressEnter()
        await scheduled.promise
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
      } finally {
        beforeAdmission.resolve()
        deferred.mockRestore()
      }
    })
  } finally {
    claim.mockRestore()
  }
})

test.each([
  { scenario: "the final text comes without its Enter", submit: false, edit: "", status: "accepted" },
  { scenario: "the final text comes with its Enter", submit: true, edit: "", status: "accepted" },
  { scenario: "the first text was edited here", submit: true, edit: "x", status: "conflict" },
])("Enter on a first text sends nothing and says so, then the right text goes once: $scenario", async ({ submit, edit, status }) => {
  const draft = drafted("an older text")
  await handedOver({ draft }, async (rig, commit) => {
    if (edit) rig.input.pressKey(edit)
    await rig.advance(0)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)

    const text = "an older text, finished"
    expect(await commit(submit, { text, caret: text.length })).toBe(status)
    if (!submit) await shows(rig, TuiLayout.StartupNotice.interrupted)
    if (!submit || status === "conflict") rig.input.pressEnter()
    const post = await sentNothingBefore(rig, edit ? draft.text + edit : text)
    // Neither the held Enter nor another one sends it again: the server hears of a later prompt next.
    await post.answer(Response.json(stored(post.sent)))
    // The prompt is free only once the accepted message was read back, which waits for its answer here.
    const read = await rig.read()
    await read.answer(Response.json(stored(post.sent)))
    await reaches(rig, "the prompt being free again", () => rig.api.prompt.snapshot().ready && !rig.api.prompt.snapshot().busy)
    rig.submit("a later prompt")
    expect(typed((await rig.post()).sent)?.text).toBe("a later prompt")
    expect(rig.prompts).toHaveLength(2)
  })
})

// The server hears of prompts in the order they were sent, so its first one shows that none was sent before.
async function sentNothingBefore(rig: Rig, text: string) {
  const post = await rig.post()
  expect(typed(post.sent)?.text).toBe(text)
  expect(rig.prompts).toHaveLength(1)
  return post
}

test("a composer's submit and the submit command send nothing of a first text, and the composer hears so", async () => {
  await handedOver({ draft: drafted("an older text") }, async (rig, commit) => {
    const submit = () => {
      const { generation, sha256, partsSha256 } = rig.api.prompt.snapshot()
      return rig.api.prompt.submit({ generation, sha256, partsSha256, correlationId: "from a plugin" }).status
    }
    expect(submit()).toBe("not-ready")
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    rig.api.keymap.dispatchCommand("prompt.submit")

    const text = "an older text, finished"
    expect(await commit(false, { text, caret: text.length })).toBe("accepted")
    expect(submit()).toBe("submitted")
    await sentNothingBefore(rig, text)
  })
})

test("a command picked in the menu does not run on a first text, and the text stays", async () => {
  await handedOver({ draft: drafted("/mode") }, async (rig, commit) => {
    rig.input.pressKey("l")
    await shows(rig, "/models")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    expect(rig.api.prompt.read().input).toBe("/model")
    expect(await commit(false, { text: "/mode of transport" })).toBe("conflict")
    rig.input.pressEnter()
    await shows(rig, "Select model")
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a prompt that brings its own text is sent while a first text is unconfirmed", async () => {
  await handedOver({ draft: drafted("an older text") }, async (rig) => {
    rig.submit("from the API")
    await sentNothingBefore(rig, "from the API")
  })
})

test.each([
  { scenario: "nothing was changed", edit: "", status: "accepted" },
  { scenario: "the text was changed before it", edit: "x", status: "conflict" },
])("after a permission the final text is still taken, unless there is something of the person's to keep: $scenario", async ({ edit, status }) => {
  const draft = drafted("an older text")
  await handedOver({ draft }, async (rig, commit) => {
    if (edit) rig.input.pressKey(edit)
    await rig.advance(0)
    await answerPermission(rig)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    const text = "an older text, finished"
    expect(await commit(false, { text, caret: text.length })).toBe(status)
    expect(rig.api.prompt.read().input).toBe(edit ? draft.text + edit : text)
    rig.input.pressEnter()
    await sentNothingBefore(rig, edit ? draft.text + edit : text)
  })
})

test.each([false, true])("a final text and its Enter do not go out on an agent and model picked since the draft came, with a permission in between: %p", async (permission) => {
  await handedOver({ draft: drafted("an older text"), secondAgent: true }, async (rig, commit) => {
    await shows(rig, "Build · Model")
    rig.api.keymap.dispatchCommand("agent.cycle")
    await shows(rig, "Deep · Other")
    if (permission) await answerPermission(rig)
    expect(await commit(true, { text: "an older text, finished" })).toBe("conflict")
    expect(rig.api.prompt.read().input).toBe("an older text")
    rig.submit("a later prompt")
    await sentNothingBefore(rig, "a later prompt")
  })
})

test("while the session retries, the line about an Enter that was not taken has a row of its own", async () => {
  await handedOver({ draft: drafted("an older text") }, async (rig) => {
    await rig.emit({ id: "evt_retry", type: "session.status",
      properties: { sessionID, status: { type: "retry", attempt: 3, message: "overloaded", next: Date.now() + 3_600_000 } } })
    await shows(rig, "attempt #3")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    const rows = (await rig.show()).split("\n")
    const row = (text: string) => rows.findIndex((line) => line.includes(text))
    expect(row(TuiLayout.StartupNotice.unconfirmed)).toBeGreaterThan(row("attempt #3"))
    expect(rig.prompts).toHaveLength(0)
  })
})

test.each([
  { final: "newer", text: "an older text, finished", notice: TuiLayout.StartupNotice.unconfirmed },
  { final: "the same", text: "an older text", notice: TuiLayout.StartupNotice.interrupted },
])("a final text that comes while a permission is in the prompt's place is not taken, its Enter sends nothing, and the line says where a newer one is: $final", async ({ text, notice }) => {
  await handedOver({ draft: drafted("an older text") }, async (rig, commit, { directory }) => {
    await askPermission(rig)
    const answer = commit(true, { text })
    const request = path.join(directory, "startup-draft.request.json")
    await reaches(rig, "the final text coming", async () => JSON.parse(await readFile(request, "utf8")).phase === "commit")
    await replyPermission(rig)
    expect(await answer).toBe("conflict")
    expect(rig.api.prompt.read().input).toBe("an older text")
    await shows(rig, notice)
    rig.submit("a later prompt")
    await sentNothingBefore(rig, "a later prompt")
  })
})

test("a first text whose final one never comes says so after two minutes, and Enter sends it then", async () => {
  await handedOver({ draft: drafted("all that came") }, async (rig, _commit, { ended }) => {
    await rig.advance(119_000)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    expect([ended(), rig.prompts]).toEqual([false, []])
    await rig.advance(1_000)
    await reaches(rig, "the end of the handover", ended)
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    rig.input.pressEnter()
    await sentNothingBefore(rig, "all that came")
  })
})

test.each([
  { final: "newer, with its Enter", text: "an older text, finished", submit: true, notice: TuiLayout.StartupNotice.elsewhereNewer },
  { final: "newer", text: "an older text, finished", submit: false, notice: TuiLayout.StartupNotice.elsewhereNewer },
  { final: "the same", text: "an older text", submit: false, notice: TuiLayout.StartupNotice.elsewhere },
])("a first text that moves to another prompt stays held there until the final one is answered, and the line tells of a newer one: $final", async ({ text, submit, notice }) => {
  await handedOver({ draft: drafted("an older text") }, async (rig, commit) => {
    rig.api.route.navigate("home")
    await shows(rig, TuiLayout.StartupNotice.elsewhere)
    expect(rig.api.prompt.read().input).toBe("an older text")
    if (submit) {
      rig.input.pressEnter()
      await shows(rig, TuiLayout.StartupNotice.elsewhereNewer)
      for (let turns = 0; turns < 20; turns++) await rig.advance(0)
      expect(rig.prompts).toHaveLength(0)
    }
    expect(await commit(submit, { text, caret: text.length })).toBe("conflict")
    await shows(rig, notice)
    expect(rig.api.prompt.read().input).toBe("an older text")
    rig.input.pressEnter()
    await sentNothingBefore(rig, "an older text")
  })
})

test("a first text that moves to another session and back is again the draft it was: held, then replaced by the final text", async () => {
  await handedOver({ draft: drafted("an older text") }, async (rig, commit) => {
    await opens(rig, otherSession.id)
    await shows(rig, TuiLayout.StartupNotice.elsewhere)
    await holds(rig, "an older text")
    await opens(rig, sessionID)
    await holds(rig, "an older text")
    const text = "an older text, finished"
    expect(await commit(false, { text, caret: text.length })).toBe("accepted")
    rig.input.pressEnter()
    await sentNothingBefore(rig, text)
  })
})

test("back in its session without an Enter anywhere, a held first text asks for none", async () => {
  await handedOver({ draft: drafted("an older text") }, async (rig, commit) => {
    await opens(rig, otherSession.id)
    await shows(rig, TuiLayout.StartupNotice.elsewhere)
    await opens(rig, sessionID)
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect(await rig.show()).not.toContain("Not submitted")
    expect(await commit(true, { text: "an older text, finished" })).toBe("accepted")
    await sentNothingBefore(rig, "an older text, finished")
  })
})

test("a first text changed in another session stays held there and back, and keeps the change", async () => {
  await handedOver({ draft: drafted("an older text") }, async (rig, commit) => {
    await opens(rig, otherSession.id)
    rig.input.pressKey("!")
    await holds(rig, "an older text!")
    await opens(rig, sessionID)
    await holds(rig, "an older text!")
    expect(await commit(true, { text: "an older text, finished" })).toBe("conflict")
    rig.input.pressEnter()
    await sentNothingBefore(rig, "an older text!")
  })
})

test("a first text whose final one never comes is held in another session until the same two minutes are over", async () => {
  await handedOver({ draft: drafted("all that came") }, async (rig, _commit, { ended }) => {
    const now = performance.now.bind(performance)
    let ahead = 0
    const clock = spyOn(performance, "now").mockImplementation(() => now() + ahead)
    const pass = (ms: number) => {
      ahead += ms
      return rig.advance(ms)
    }
    try {
      await pass(60_000)
      await opens(rig, otherSession.id)
      await pass(30_000)
      await holds(rig, "all that came")
      expect(ended()).toBe(false)
      await pass(30_000)
      await reaches(rig, "the end of the handover", ended)
      await shows(rig, TuiLayout.StartupNotice.elsewhereNewer)
      rig.input.pressEnter()
      await sentNothingBefore(rig, "all that came")
    } finally {
      clock.mockRestore()
    }
  })
})

test.each([
  { when: "while its session is shown", away: false },
  { when: "on the way back from another session", away: true },
])("a first text stays held when a prompt the server turned down is put above it, $when", async ({ away }) => {
  await handedOver({ draft: drafted("an older text") }, async (rig, commit) => {
    // Put aside, so that something else can be sent, and taken back while that is on its way.
    rig.api.keymap.dispatchCommand("prompt.stash")
    await reaches(rig, "the text put aside", () => rig.api.prompt.read().input === "")
    rig.submit("turned down")
    const post = await rig.post()
    rig.api.keymap.dispatchCommand("prompt.stash.pop")
    await reaches(rig, "the text taken back", () => rig.api.prompt.read().input === "an older text")
    if (away) await opens(rig, otherSession.id)
    await post.answer(Response.json({ name: "PromptAdmissionError", data: { message: "Held for review", possiblyAccepted: false } }, { status: 400 }))
    await (await rig.read()).answer(notFound())
    if (away) rig.api.route.navigate("session", { sessionID })
    const merged = "turned down\n\n--\n\nan older text"
    await reaches(rig, "the prompt coming back", () => rig.api.prompt.read().input === merged)
    rig.input.pressEnter()
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect([rig.api.prompt.read().input, rig.prompts.length]).toEqual([merged, 1])
    expect(await commit(false, { text: "an older text, finished" })).toBe("conflict")
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    rig.input.pressEnter()
    expect(typed((await rig.post()).sent)?.text).toBe(merged)
  })
})

test.each([false, true])("a fork that opens with text of its own answers Vibeterm, and the first text waits for an empty prompt and tells of the newer one, with a permission in between: %p", async (permission) => {
  await handedOver({ draft: drafted("an older text") }, async (rig, commit) => {
    const sent = { messageID: "msg_earlier", parts: [{ id: "prt_earlier", type: "text", text: "asked before" }] }
    await rig.emit({ id: "evt_message", type: "message.updated", properties: { sessionID, info: storedInfo(sent) } })
    await rig.emit({ id: "evt_part", type: "message.part.updated", properties: { sessionID, part: storedText(sent), time: 1 } })
    rig.api.keymap.dispatchCommand("session.fork")
    await shows(rig, "Full session")
    rig.input.pressArrow("down")
    await rig.advance(0)
    rig.input.pressEnter()
    await reaches(rig, "the fork", () => rig.api.prompt.read().sessionID === otherSession.id && rig.api.prompt.read().input === "asked before")
    if (permission) {
      await answerPermission(rig, otherSession.id)
      await reaches(rig, "the fork's prompt again", () => rig.api.prompt.read().input === "asked before")
    }

    expect(await commit(true, { text: "an older text, finished" })).toBe("conflict")
    expect([rig.api.prompt.read().input, rig.prompts]).toEqual(["asked before", []])
    await empty(rig)
    await opens(rig, sessionID)
    await reaches(rig, "the first text", () => rig.api.prompt.read().input === "an older text")
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
  })
})

test("a first text with something pasted to it stays held after a permission, and Vibeterm gets its answer", async () => {
  await handedOver({ draft: drafted("an older text ") }, async (rig, commit) => {
    await rig.input.pasteBracketedText("one\ntwo\nthree\nfour\nfive\nsix")
    await reaches(rig, "the pasted block", () => rig.api.prompt.read().parts.length > 0)
    await answerPermission(rig)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect(rig.prompts).toHaveLength(0)
    expect(await commit(true, { text: "an older text, finished" })).toBe("conflict")
    rig.input.pressEnter()
    const post = await rig.post()
    expect(typed(post.sent)?.text).toContain("one\ntwo\nthree")
    expect(rig.prompts).toHaveLength(1)
  })
})

test("Enter in the popup on a first text typed on into a name of the server's keeps the popup, and runs nothing until the final text is answered", async () => {
  const commands = Promise.withResolvers<Response>()
  const ran: string[] = []
  await handedOver({ draft: drafted("/ini"), commands: () => commands.promise, onCommand: (body) => ran.push(body) }, async (rig, commit) => {
    rig.input.pressKey("t")
    await reaches(rig, "the popup", () => rig.api.prompt.snapshot().reason === "syncing")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect(rig.api.prompt.snapshot().reason).toBe("syncing")

    // The text was edited here, so Vibeterm keeps its final one, and the refused Enter is not made up for.
    expect(await commit(true, { text: "/initial" })).toBe("conflict")
    commands.resolve(Response.json([{ name: "init", template: "", hints: [] }]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect([rig.api.prompt.read().input, ran, rig.prompts]).toEqual(["/init", [], []])

    // As anywhere, the popup fills in a command of the server, and the next Enter runs it.
    rig.input.pressEnter()
    await reaches(rig, "the name filled in", () => rig.api.prompt.read().input === "/init ")
    rig.input.pressEnter()
    await reaches(rig, "the command", () => ran.length > 0)
    expect(ran.map((body) => JSON.parse(body).command)).toEqual(["init"])
    expect(rig.prompts).toHaveLength(0)
  })
})

test("Enter on a first text sends it once Vibeterm has given the handover up", async () => {
  await handedOver({ draft: drafted("all there is") }, async (rig, _commit, { directory }) => {
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    expect(rig.prompts).toHaveLength(0)
    await rm(directory, { recursive: true })
    rig.input.pressEnter()
    await sentNothingBefore(rig, "all there is")
  })
})

async function opens(rig: Rig, id: string) {
  rig.api.route.navigate("session", { sessionID: id })
  await reaches(rig, `opening ${id}`, () => rig.api.prompt.read().sessionID === id && rig.api.prompt.snapshot().ready)
}

// Enter sends nothing of a held text, which stays, and the line under it does not ask for another Enter.
async function holds(rig: Rig, text: string) {
  expect(rig.api.prompt.read().input).toBe(text)
  rig.input.pressEnter()
  await shows(rig, TuiLayout.StartupNotice[rig.api.prompt.read().sessionID === sessionID ? "unconfirmed" : "elsewhereNewer"])
  for (let turns = 0; turns < 20; turns++) await rig.advance(0)
  expect([rig.api.prompt.read().input, rig.prompts]).toEqual([text, []])
}

type Rig = Parameters<Parameters<typeof whileRunning>[1]>[0]

// A prompt closed with text in it hands that text to the next one mounted, which is the next test's.
async function empty(rig: Rig) {
  rig.input.pressKey("u", { ctrl: true })
  rig.input.pressKey("k", { ctrl: true })
  await rig.advance(0)
}

// What the instant screen hands the real prompt, once: the text typed there and an Enter queued on `agent`.
async function takenOver(
  input: { text: string; width?: number; agent?: string; variants?: { shown?: string; pinned: string }; enter?: boolean; action?: string; leader?: InstantKeys.Key; sessionID?: string; expired?: { sessionID: string | null | undefined }; session?: () => Promise<Response>; commands?: () => Promise<Response>; onCommand?: (body: string) => void },
  body: Parameters<typeof whileRunning>[1],
) {
  const selection = { agent: input.agent ?? "build", providerID: "test", modelID: "model", variant: undefined, defaultVariant: input.variants?.shown }
  const claims = [
    { screen: true, text: input.text, caret: input.text.length, placeholder: 0, queued: input.enter === false ? undefined : { selection }, action: input.action, leader: input.leader, revision: 1, homeBottomRows: 3, expired: input.expired },
  ]
  const claim = spyOn(InstantPrompt, "claim").mockImplementation((target) => (target ? claims.shift() : undefined))
  try {
    await whileRunning(input.sessionID ? { hydrate: true, session: input.session, commands: input.commands, onCommand: input.onCommand } : { home: true, slowPlugins: true, width: input.width, pinned: input.variants?.pinned, commands: input.commands, onCommand: input.onCommand }, async (rig) => {
      await body(rig).finally(() => empty(rig))
    })
  } finally {
    claim.mockRestore()
  }
}

test.each(["typed before the TUI loaded", "look at @foo", "/unknown thing"])(
  "Enter pressed on the instant screen sends the prompt once the TUI has taken over: %s",
  async (text) => {
    await takenOver({ text }, async (rig) => {
      const post = await rig.post()
      expect(typed(post.sent)?.text).toBe(text)
      expect(rig.prompts).toHaveLength(1)
    })
  },
)

test("a queued Enter on a command of the TUI runs it, as picking it in the menu does", async () => {
  await takenOver({ text: "/models" }, async (rig) => {
    await shows(rig, "Select model")
    expect(rig.api.prompt.read().input).toBe("")
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a queued Enter on a server command waits for the server's commands, then runs it", async () => {
  const commands = Promise.withResolvers<Response>()
  const ran: string[] = []
  await takenOver(
    { text: "/init", commands: () => commands.promise, onCommand: (body) => ran.push(body) },
    async (rig) => {
      for (let turns = 0; turns < 20; turns++) await rig.advance(0)
      await shows(rig, TuiLayout.StartupNotice.queued)
      commands.resolve(Response.json([{ name: "init", template: "", hints: [] }]))
      await reaches(rig, "running the command", () => ran.length > 0)
      expect(ran.map((body) => JSON.parse(body).command)).toEqual(["init"])
      expect(rig.prompts).toHaveLength(0)
    },
  )
})

test("a queued Enter on a lone unknown command says so, and further ones pick no loose match", async () => {
  const ran: string[] = []
  const commands = async () => Response.json([{ name: "review", description: "compact review of changes", template: "", hints: [] }])
  await takenOver({ text: "/compact", commands, onCommand: (body) => ran.push(body) }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.unknown)
    for (const _ of [1, 2, 3]) {
      rig.input.pressEnter()
      await rig.advance(0)
      await shows(rig, TuiLayout.StartupNotice.unknown)
    }
    expect(rig.api.prompt.read().input).toBe("/compact")
    expect(ran).toEqual([])
    expect(rig.prompts).toHaveLength(0)
    // The first edit clears the message and opens the menu as usual.
    rig.input.pressBackspace()
    await shows(rig, "/review")
    expect(await rig.show()).not.toContain(TuiLayout.StartupNotice.unknown)
  })
})

test("a queued Enter is not sent on another default variant than the instant screen named", async () => {
  await takenOver({ text: "changed default", variants: { shown: "high", pinned: "max" } }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.changed)
    expect(rig.prompts).toHaveLength(0)
  })
  // The same default, and a cache from before it was recorded, send as before, and without a variant.
  for (const shown of ["max", undefined])
    await takenOver({ text: "same default", variants: { shown, pinned: "max" } }, async (rig) => {
      expect((await rig.post()).sent).not.toHaveProperty("variant")
    })
})

test("a queued Enter whose agent changed says so until the draft is edited, and sends nothing", async () => {
  await takenOver({ text: "typed for another agent", agent: "plan" }, async (rig) => {
    await rig.advance(0)
    await shows(rig, TuiLayout.StartupNotice.changed)
    rig.input.pressKey("x")
    await hides(rig, TuiLayout.StartupNotice.changed)
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a narrow terminal still says that nothing was sent", async () => {
  await takenOver({ text: "typed for another agent", agent: "plan", width: 44 }, async (rig) => {
    await shows(rig, "Not submitted")
    expect(await rig.show()).not.toContain(TuiLayout.StartupNotice.changed)
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a narrow terminal still says that nothing was sent of a first text held in another prompt", async () => {
  await handedOver({ draft: drafted("an older text") }, async (rig, commit) => {
    rig.api.route.navigate("home")
    await shows(rig, TuiLayout.StartupNotice.elsewhere)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.elsewhereNewer)
    rig.resize(44)
    await shows(rig, "Not submitted")
    expect(await rig.show()).not.toContain("Typed elsewhere")
    expect(rig.prompts).toHaveLength(0)
    expect(await commit(false)).toBe("conflict")
  })
})

test("a key typed after the TUI took over, before the session has loaded, cancels the queued Enter", async () => {
  await takenOver({ text: "not finished", sessionID }, async (rig) => {
    const history = await rig.history()
    await shows(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressKey("x")
    await hides(rig, TuiLayout.StartupNotice.queued)
    await history.answer(Response.json([]))
    await rig.advance(0)
    expect(rig.api.prompt.read().input).toBe("not finishedx")
    expect(rig.prompts).toHaveLength(0)
  })
})

test("in a session a command from the instant screen waits for the Enter pressed there, then opens", async () => {
  await takenOver({ text: "send it", sessionID, action: "model.list" }, async (rig) => {
    const history = await rig.history()
    await shows(rig, TuiLayout.StartupNotice.queued)
    expect(await rig.show()).not.toContain("Select model")
    await history.answer(Response.json([]))
    expect(typed((await rig.post()).sent)?.text).toBe("send it")
    await shows(rig, "Select model")
    expect([rig.api.prompt.read().input, rig.prompts.length]).toEqual(["", 1])
  })
})

test("a command from the instant screen opens after an Enter that is refused, and the text stays", async () => {
  await takenOver({ text: "typed for another agent", agent: "plan", sessionID, action: "model.list" }, async (rig) => {
    const history = await rig.history()
    await shows(rig, TuiLayout.StartupNotice.queued)
    await history.answer(Response.json([]))
    await shows(rig, "Select model")
    expect([rig.api.prompt.read().input, rig.prompts]).toEqual(["typed for another agent", []])
    rig.input.pressKey(ESCAPE)
    await hides(rig, "Select model")
    await shows(rig, TuiLayout.StartupNotice.changed)
  })
})

test("on the home screen an Enter that starts a session takes a waiting command along", async () => {
  await takenOver({ text: "start it", action: "model.list" }, async (rig) => {
    expect(typed((await rig.post()).sent)?.text).toBe("start it")
    for (let turns = 0; turns < 40; turns++) await rig.advance(10)
    expect(await rig.show()).not.toContain("Select model")
  })
})

test.each([
  { ends: "Escape", act: async (rig: Rig) => rig.input.pressKey(ESCAPE), text: "a text" },
  { ends: "an edit", act: async (rig: Rig) => rig.input.pressKey("x"), text: "a textx" },
  { ends: "an Enter", act: async (rig: Rig) => rig.input.pressEnter(), text: "" },
  { ends: "a history that fails to load", act: async () => {}, text: "a text", failed: true },
])("a command from the instant screen that still waits ends with $ends", async ({ act, text, failed }) => {
  await takenOver({ text: "a text", enter: false, sessionID, action: "model.list" }, async (rig) => {
    const history = await rig.history()
    await act(rig)
    await reaches(rig, "the text", () => rig.api.prompt.read().input === text)
    await history.answer(failed ? Response.json({ name: "UnknownError", data: { message: "gone" } }, { status: 500 }) : Response.json([]))
    for (let turns = 0; turns < 40; turns++) await rig.advance(0)
    if (failed) {
      rig.api.keymap.dispatchCommand("session.history.retry")
      await (await rig.history()).answer(Response.json([]))
      for (let turns = 0; turns < 40; turns++) await rig.advance(0)
    }
    expect(await rig.show()).not.toContain("Select model")
    expect([rig.api.prompt.read().input, rig.prompts.length]).toEqual([text, text ? 0 : 1])
  })
})

test.each([true, false])("a command from the instant screen waits for the final text of a handed-over draft, then opens (with its Enter: %p)", async (submit) => {
  await handedOver({ draft: drafted("an older text"), instant: true, action: "model.list" }, async (rig, commit) => {
    for (let turns = 0; turns < 20; turns++) await rig.advance(250)
    await shows(rig, TuiLayout.StartupNotice.waiting)
    expect(await rig.show()).not.toContain("Select model")
    const text = "an older text, finished"
    expect(await commit(submit, { text, caret: text.length })).toBe("accepted")
    if (submit) expect(typed((await rig.post()).sent)?.text).toBe(text)
    await rig.advance(250)
    await shows(rig, "Select model")
    expect([rig.api.prompt.read().input, rig.prompts.length]).toEqual(submit ? ["", 1] : [text, 0])
    rig.input.pressKey(ESCAPE)
    await hides(rig, "Select model")
  })
})

test("a switch from the instant screen waits neither for the final text of a handed-over draft nor for the history", async () => {
  await handedOver({ draft: drafted("an older text"), instant: true, hydrate: true, action: "session.toggle.timestamps" }, async (rig, commit) => {
    const history = await rig.history()
    await reaches(rig, "the switch", () => rig.api.kv.get("timestamps") === "show")
    expect(await rig.show()).not.toContain(TuiLayout.StartupNotice.waiting)
    await history.answer(Response.json([]))
    expect(await commit(false)).toBe("accepted")
    for (let turns = 0; turns < 20; turns++) await rig.advance(250)
    expect(rig.api.kv.get<string>("timestamps")).toBe("show")
  })
})

test("an Enter on a handed-over draft drops a command from the instant screen that still waits", async () => {
  await handedOver({ draft: drafted("a text"), instant: true, hydrate: true, action: "model.list" }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(false)).toBe("accepted")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    await history.answer(Response.json([]))
    expect(typed((await rig.post()).sent)?.text).toBe("a text")
    for (let turns = 0; turns < 20; turns++) await rig.advance(250)
    expect(await rig.show()).not.toContain("Select model")
  })
})

test("a leader key read last by the instant screen counts for the first key after it", async () => {
  await takenOver({ text: "a text", enter: false, leader: InstantKeys.key("x", { ctrl: true }) }, async (rig) => {
    rig.input.pressKey("m")
    await shows(rig, "Select model")
    expect(rig.api.prompt.read().input).toBe("a text")
    rig.input.pressKey(ESCAPE)
    await hides(rig, "Select model")
  })
})

// Vibeterm hands over a draft in two messages: the text first, then, once its own input has settled, whether to send it.
async function handedOver(
  input: { draft: StartupDraft; instant?: boolean; action?: string; hydrate?: boolean; secondAgent?: boolean; session?: () => Promise<Response>; commands?: () => Response | Promise<Response>; onCommand?: (body: string) => void },
  body: (rig: Rig, commit: (submit: boolean, last?: Partial<StartupDraft>) => Promise<unknown>, handover: { directory: string; ended: () => boolean }) => Promise<void>,
) {
  await using tmp = await tmpdir()
  const { draft } = input
  const state = transfer(tmp.path, sessionID)
  const receipt = { version: 1, handoffID: draft.handoffID, phase: "offer", revision: draft.revision, status: "accepted" } as const
  if (state && input.instant) Object.assign(state, { offer: { receipt, fingerprint: "" }, offerAcknowledged: true })
  const claims = input.instant
    ? [{ screen: true, text: draft.text, caret: draft.caret, placeholder: 0, revision: 0, homeBottomRows: 3, action: input.action, draft: { draft, revision: 0 } }]
    : []
  const claim = spyOn(InstantPrompt, "claim").mockImplementation((target) => (target ? claims.shift() : undefined))
  const transfers = [state]
  const claimDraft = spyOn(InstantPrompt, "claimDraft").mockImplementation((target) => (target ? transfers.shift() : undefined))
  try {
    await whileRunning({ commands: input.commands, onCommand: input.onCommand, hydrate: input.hydrate, secondAgent: input.secondAgent, session: input.session }, async (rig) => {
      if (!input.instant) expect(await publish(tmp.path, draft)).toBe("accepted")
      await rig.advance(0)
      expect(rig.api.prompt.read().input).toBe(draft.text)
      await body(rig, (submit, last) => publish(tmp.path, { ...draft, ...last, phase: "commit", revision: draft.revision + 1, submit }), { directory: tmp.path, ended: () => state?.finished === true })
        .finally(() => empty(rig))
    })
  } finally {
    claim.mockRestore()
    claimDraft.mockRestore()
  }
}

const drafted = (text: string): StartupDraft => ({ ...offer, text, caret: text.length })

async function reaches(rig: Rig, what: string, done: () => boolean | Promise<boolean>) {
  const deadline = performance.now() + WAIT_MS
  while (!(await done())) {
    if (performance.now() > deadline) throw new Error(`${what} never happened\n${await rig.show()}`)
    await rig.advance(0)
  }
}

const shows = (rig: Rig, text: string) => reaches(rig, `showing "${text}"`, async () => (await rig.show()).includes(text))

// Escape as the kitty keyboard protocol sends it: a bare ESC byte only counts once the parser has waited for more.
const ESCAPE = "\x1b[27u"

const hides = (rig: Rig, text: string) =>
  reaches(rig, `hiding "${text}"`, async () => !(await rig.show()).includes(text))

test.each([
  { taker: "the mounted prompt", instant: false },
  { taker: "the instant screen", instant: true },
])("an Enter Vibeterm hands over sends text ending in a mention, offered to $taker", async ({ instant }) => {
  await handedOver({ draft: drafted("look at @foo"), instant }, async (rig, commit) => {
    expect(await commit(true)).toBe("accepted")
    const post = await rig.post()
    expect(typed(post.sent)?.text).toBe("look at @foo")
    expect(rig.prompts).toHaveLength(1)
  })
})

test.each([
  { taker: "the mounted prompt", instant: false },
  { taker: "the instant screen", instant: true },
])("an Enter Vibeterm hands over runs a command of the TUI, offered to $taker", async ({ instant }) => {
  await handedOver({ draft: drafted("/models"), instant }, async (rig, commit) => {
    expect(await commit(true)).toBe("accepted")
    await shows(rig, "Select model")
    expect(rig.api.prompt.read().input).toBe("")
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a draft Vibeterm hands over without an Enter opens the menu once the person types", async () => {
  await handedOver({ draft: drafted("/unknown") }, async (rig, commit) => {
    expect(await commit(false)).toBe("accepted")
    rig.input.pressKey("x")
    await shows(rig, "No matching items")
    expect(rig.api.prompt.read().input).toBe("/unknownx")
    expect(rig.prompts).toHaveLength(0)
  })
})

test.each([
  { kind: "the TUI", text: "/models" },
  { kind: "the server", text: "/init" },
])("a handed-over Enter does not run a command of $kind that would drop the draft's options", async ({ text }) => {
  const promptOptions = { agent: "build", priority: "P1" } as const
  const commands = () => Response.json([{ name: "init", template: "", hints: [] }])
  await handedOver({ draft: { ...drafted(text), promptOptions }, commands }, async (rig, commit) => {
    expect(await commit(true)).toBe("accepted")
    await shows(rig, TuiLayout.StartupNotice.options)
    expect(rig.api.prompt.read()).toMatchObject({ input: text, promptOptions: { priority: "P1" } })
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a second Enter on slash text that is still waiting does not send it to the model", async () => {
  const commands = Promise.withResolvers<Response>()
  const ran: string[] = []
  await takenOver({ text: "/init", commands: () => commands.promise, onCommand: (body) => ran.push(body) }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressEnter()
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect(rig.prompts).toHaveLength(0)
    await shows(rig, TuiLayout.StartupNotice.queued)
    commands.resolve(Response.json([{ name: "init", template: "", hints: [] }]))
    await reaches(rig, "running the command", () => ran.length > 0)
    expect(ran.map((body) => JSON.parse(body).command)).toEqual(["init"])
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a second Enter on a TUI command whose agent changed runs the command", async () => {
  await takenOver({ text: "/models", agent: "plan" }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.changed)
    rig.input.pressEnter()
    await shows(rig, "Select model")
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a TUI command does not wait for the server's commands", async () => {
  const commands = Promise.withResolvers<Response>()
  await takenOver({ text: "/models", commands: () => commands.promise }, async (rig) => {
    await shows(rig, "Select model")
    commands.resolve(Response.json([]))
  })
})

test("slash text says so when the server's commands do not load, and Enter tries again", async () => {
  const commands = Promise.withResolvers<Response>()
  await takenOver({ text: "/init", commands: () => commands.promise }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.queued)
    // The wait armed before this body runs on the real clock; a new Enter arms one on the test's.
    rig.input.pressKey(ESCAPE)
    await hides(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    await rig.advance(15_000)
    await shows(rig, TuiLayout.StartupNotice.commands)
    expect(rig.api.prompt.read().input).toBe("/init")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    expect(rig.prompts).toHaveLength(0)
    commands.resolve(Response.json([]))
  })
})

test("Escape takes back an Enter that is still waiting, and a later Enter queues it again", async () => {
  const commands = Promise.withResolvers<Response>()
  const ran: string[] = []
  await takenOver({ text: "/init", commands: () => commands.promise, onCommand: (body) => ran.push(body) }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressKey(ESCAPE)
    await hides(rig, TuiLayout.StartupNotice.queued)
    commands.resolve(Response.json([{ name: "init", template: "", hints: [] }]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect(rig.api.prompt.read().input).toBe("/init")
    expect(ran).toEqual([])
    rig.input.pressEnter()
    await reaches(rig, "running the command", () => ran.length > 0)
    expect(ran.map((body) => JSON.parse(body).command)).toEqual(["init"])
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a server command comes before the TUI's alias of the same name", async () => {
  const ran: string[] = []
  const commands = async () => Response.json([{ name: "clear", template: "", hints: [] }])
  await takenOver({ text: "/clear", commands, onCommand: (body) => ran.push(body) }, async (rig) => {
    await reaches(rig, "running the command", () => ran.length > 0)
    expect(ran.map((body) => JSON.parse(body).command)).toEqual(["clear"])
  })
})

test("a queued Enter on an unknown command with a space after it sends the text", async () => {
  await takenOver({ text: "/tmp/foo " }, async (rig) => {
    const post = await rig.post()
    expect(typed(post.sent)?.text).toBe("/tmp/foo ")
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a handed-over Enter on an unknown command says so, and so does the next one", async () => {
  await handedOver({ draft: { ...drafted("/unknown"), caret: 0 } }, async (rig, commit) => {
    expect(await commit(true)).toBe("accepted")
    await shows(rig, TuiLayout.StartupNotice.unknown)
    rig.input.pressEnter()
    await rig.advance(0)
    await shows(rig, TuiLayout.StartupNotice.unknown)
    expect(rig.api.prompt.read().input).toBe("/unknown")
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a space typed right after a queued Enter on an unknown command shows no message for the old text", async () => {
  await handedOver({ draft: drafted("/unknown") }, async (rig, commit) => {
    const scheduled = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const sleep = Bun.sleep
    const deferred = spyOn(Bun, "sleep").mockImplementation((duration) => {
      if (duration !== 0) return sleep(duration)
      scheduled.resolve()
      return resume.promise
    })
    try {
      expect(await commit(true)).toBe("accepted")
      await scheduled.promise
      rig.input.pressKey(" ")
      await rig.advance(0)
      expect(rig.api.prompt.read().input).toBe("/unknown ")
      resume.resolve()
      for (let turns = 0; turns < 20; turns++) await rig.advance(0)
      expect(await rig.show()).not.toContain(TuiLayout.StartupNotice.unknown)
      expect(rig.prompts).toHaveLength(0)
    } finally {
      resume.resolve()
      deferred.mockRestore()
    }
  })
})

// A permission replaces the prompt until it is answered.
async function answerPermission(rig: Rig, session = sessionID) {
  await askPermission(rig, session)
  await replyPermission(rig, session)
}

async function askPermission(rig: Rig, session = sessionID) {
  await rig.emit({
    id: "evt_asked",
    type: "permission.asked",
    properties: { id: "per_1", sessionID: session, permission: "bash", patterns: ["ls"], metadata: { command: "ls" }, always: [] },
  })
  await shows(rig, "Permission required")
}

async function replyPermission(rig: Rig, session = sessionID) {
  await rig.emit({ id: "evt_replied", type: "permission.replied", properties: { sessionID: session, requestID: "per_1", reply: "once" } })
  await hides(rig, "Permission required")
}

test.each(["typed before the TUI loaded", "look at @foo", "/models"])(
  "a permission that takes the prompt from a waiting Enter leaves the text and says it was not submitted: %s",
  async (text) => {
    await takenOver({ text, sessionID }, async (rig) => {
      const history = await rig.history()
      await shows(rig, TuiLayout.StartupNotice.queued)
      await answerPermission(rig)
      await shows(rig, TuiLayout.StartupNotice.interrupted)
      await history.answer(Response.json([]))
      for (let turns = 0; turns < 20; turns++) await rig.advance(0)
      await shows(rig, TuiLayout.StartupNotice.interrupted)
      expect(rig.api.prompt.read().input).toBe(text)
      expect(rig.prompts).toHaveLength(0)
      // The next Enter does what the lost one would have done.
      rig.input.pressEnter()
      if (text === "/models") {
        await shows(rig, "Select model")
        return expect(rig.prompts).toHaveLength(0)
      }
      expect(typed((await rig.post()).sent)?.text).toBe(text)
    })
  },
)

test.each([
  { state: "as handed over", edited: false },
  { state: "edited here", edited: true },
])("a permission that takes the prompt from a waiting Enter keeps a handed-over draft and its options, $state", async ({ edited }) => {
  const promptOptions = { agent: "build", priority: "P1" } as const
  await handedOver({ draft: { ...drafted("a draft to keep"), promptOptions }, hydrate: true }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(!edited)).toBe("accepted")
    if (edited) {
      rig.input.pressKey("x")
      await rig.advance(0)
      rig.input.pressEnter()
    }
    await shows(rig, TuiLayout.StartupNotice.queued)
    await answerPermission(rig)
    await shows(rig, TuiLayout.StartupNotice.interrupted)
    await history.answer(Response.json([]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect(rig.prompts).toHaveLength(0)
    rig.input.pressEnter()
    const post = await rig.post()
    expect(typed(post.sent)?.text).toBe(edited ? "a draft to keepx" : "a draft to keep")
    expect(post.sent).toMatchObject({ promptOptions })
  })
})

test("text the instant screen had to give up reaches the next prompt, unsent and with a message", async () => {
  await takenOver({ text: "waited too long", expired: { sessionID: null } }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.interrupted)
    expect(rig.api.prompt.read().input).toBe("waited too long")
    expect(rig.prompts).toHaveLength(0)
    rig.input.pressKey("x")
    await hides(rig, TuiLayout.StartupNotice.interrupted)
  })
})

test.each([true, false])("text typed for another session says so where it lands, with an Enter: %p", async (enter) => {
  await takenOver({ text: "for the subagent", enter, expired: { sessionID: "ses_child" } }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.elsewhere)
    expect(rig.api.prompt.read().input).toBe("for the subagent")
    expect(rig.prompts).toHaveLength(0)
    rig.input.pressEnter()
    expect(typed((await rig.post()).sent)?.text).toBe("for the subagent")
  })
})

test("a second Enter on ordinary text while the session loads does not skip the agent and model check", async () => {
  await takenOver({ text: "typed for another agent", agent: "plan", sessionID }, async (rig) => {
    const history = await rig.history()
    await shows(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressEnter()
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect(rig.prompts).toHaveLength(0)
    await history.answer(Response.json([]))
    await shows(rig, TuiLayout.StartupNotice.changed)
    expect(rig.prompts).toHaveLength(0)
    // The prompt now shows the agent and model that loaded, so this Enter sends on them.
    rig.input.pressEnter()
    expect(typed((await rig.post()).sent)?.text).toBe("typed for another agent")
  })
})

// The session's own record, with the agent and model it is on.
const recorded = async () => Response.json({ ...session, agent: "build", model: { providerID: "test", id: "model" } })

test("an Enter waiting for a session whose messages fail to load is sent", async () => {
  await takenOver({ text: "send me anyway", sessionID, session: recorded }, async (rig) => {
    const history = await rig.history()
    await shows(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressEnter()
    await rig.advance(0)
    expect(rig.prompts).toHaveLength(0)
    await history.answer(Response.json({ message: "no history" }, { status: 500 }))
    expect(typed((await rig.post()).sent)?.text).toBe("send me anyway")
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a session whose messages fail to load still checks the agent, and the next Enter sends", async () => {
  await takenOver({ text: "typed for another agent", agent: "plan", sessionID }, async (rig) => {
    const history = await rig.history()
    await history.answer(Response.json({ message: "no history" }, { status: 500 }))
    await shows(rig, TuiLayout.StartupNotice.changed)
    expect(rig.prompts).toHaveLength(0)
    rig.input.pressEnter()
    expect(typed((await rig.post()).sent)?.text).toBe("typed for another agent")
  })
})

test("a session with neither messages nor a recorded agent asks for another Enter", async () => {
  await takenOver({ text: "on which agent?", sessionID }, async (rig) => {
    const history = await rig.history()
    rig.input.pressEnter()
    await history.answer(Response.json({ message: "no history" }, { status: 500 }))
    await shows(rig, TuiLayout.StartupNotice.changed)
    expect(rig.prompts).toHaveLength(0)
    rig.input.pressEnter()
    expect(typed((await rig.post()).sent)?.text).toBe("on which agent?")
  })
})

test("a slash command waiting for a session whose messages fail to load runs", async () => {
  const ran: string[] = []
  const commands = async () => Response.json([{ name: "init", template: "", hints: [] }])
  await takenOver({ text: "/init", sessionID, session: recorded, commands, onCommand: (body) => ran.push(body) }, async (rig) => {
    const history = await rig.history()
    await history.answer(Response.json({ message: "no history" }, { status: 500 }))
    await reaches(rig, "running the command", () => ran.length > 0)
    expect(ran.map((body) => JSON.parse(body).command)).toEqual(["init"])
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a session that fails to load leaves the text of a waiting Enter on the home screen, unsent and with a message", async () => {
  const answer = Promise.withResolvers<Response>()
  const session = () => answer.promise.then((response) => response.clone())
  await takenOver({ text: "keep me", sessionID, session }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.queued)
    answer.resolve(Response.json({ message: "no session" }, { status: 500 }))
    await shows(rig, TuiLayout.StartupNotice.elsewhere)
    expect(rig.api.route.current.name).toBe("home")
    expect(rig.api.prompt.read().input).toBe("keep me")
    expect(rig.prompts).toHaveLength(0)
  })
})

test.each(["/init", "/init with arguments"])(
  "slash text says so when the server fails to list its commands, and Enter asks for them again: %s",
  async (text) => {
    const ran: string[] = []
    const answers = [Response.json({ message: "no commands" }, { status: 500 })]
    const commands = async () => answers.shift() ?? Response.json([{ name: "init", template: "", hints: [] }])
    await takenOver({ text, commands, onCommand: (body) => ran.push(body) }, async (rig) => {
      await shows(rig, TuiLayout.StartupNotice.commands)
      expect(rig.api.prompt.read().input).toBe(text)
      rig.input.pressEnter()
      await reaches(rig, "running the command", () => ran.length > 0)
      expect(ran.map((body) => JSON.parse(body).command)).toEqual(["init"])
      expect(rig.prompts).toHaveLength(0)
    })
  },
)

test("an edited draft starting with a slash is sent once the server lists its commands again", async () => {
  const answers = [Response.json({ message: "no commands" }, { status: 500 })]
  const commands = () => answers.shift() ?? Response.json([])
  await handedOver({ draft: drafted("/tmp/foo is full"), commands }, async (rig, commit) => {
    expect(await commit(true)).toBe("accepted")
    await shows(rig, TuiLayout.StartupNotice.commands)
    rig.input.pressKey("x")
    await rig.advance(0)
    rig.input.pressEnter()
    expect(typed((await rig.post()).sent)?.text).toBe("/tmp/foo is fullx")
  })
})

test.each([
  { choice: "an agent that is gone", agent: "gone", sent: false },
  { choice: "an agent there is", agent: "build", sent: true },
])("Enter pressed before a handed-over draft has loaded still checks its choice of $choice", async ({ agent, sent }) => {
  await handedOver({ draft: { ...drafted("on the agent I chose"), profile: { agent } }, hydrate: true }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(false)).toBe("accepted")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    await history.answer(Response.json([]))
    if (sent) return expect(typed((await rig.post()).sent)?.text).toBe("on the agent I chose")
    await shows(rig, TuiLayout.StartupNotice.changed)
    expect(rig.api.prompt.read().input).toBe("on the agent I chose")
    expect(rig.prompts).toHaveLength(0)
    // The prompt has shown the agent it is on since, so this Enter means that one.
    rig.input.pressEnter()
    expect(typed((await rig.post()).sent)?.text).toBe("on the agent I chose")
  })
})

test("an Enter pressed early sends on a chosen agent that brings its own model", async () => {
  await handedOver({ draft: { ...drafted("on deep"), profile: { agent: "deep" } }, hydrate: true, secondAgent: true }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(false)).toBe("accepted")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    await history.answer(Response.json([]))
    expect((await rig.post()).sent).toMatchObject({ agent: "deep", model: { providerID: "test", modelID: "other" } })
  })
})

test("a second early Enter does not skip the check of a refused agent while the commands load", async () => {
  const commands = Promise.withResolvers<Response>()
  const draft = { ...drafted("/tmp/foo is full"), profile: { agent: "gone" } }
  await handedOver({ draft, hydrate: true, commands: () => commands.promise }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(false)).toBe("accepted")
    rig.input.pressEnter()
    await history.answer(Response.json([]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    await shows(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressEnter()
    await rig.advance(0)
    commands.resolve(Response.json([]))
    await shows(rig, TuiLayout.StartupNotice.changed)
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a late failure to list the commands does not drop the list a newer request brought", async () => {
  const first = Promise.withResolvers<Response>()
  const answers = [first.promise, Promise.resolve(Response.json([{ name: "init", template: "", hints: [] }]))]
  const ran: string[] = []
  const commands = () => answers.shift() ?? Promise.resolve(Response.json([]))
  await takenOver({ text: "/init", commands, onCommand: (body) => ran.push(body) }, async (rig) => {
    await shows(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressKey(ESCAPE)
    await hides(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    await rig.advance(15_000)
    await shows(rig, TuiLayout.StartupNotice.commands)
    rig.input.pressEnter()
    await reaches(rig, "running the command", () => ran.length > 0)
    expect(ran).toHaveLength(1)
    const late = Response.json({ message: "too late" }, { status: 500 })
    const read = Promise.withResolvers<void>()
    const text = late.text.bind(late)
    late.text = () => text().finally(read.resolve)
    first.resolve(late)
    await read.promise
    await rig.advance(0)
    await rig.input.typeText("/ini")
    await shows(rig, "/init")
  })
})

test("a mounted, empty prompt takes the text when the startup screen expires", async () => {
  const kept = { screen: true, text: "for a session that failed", caret: 3, placeholder: 0, queued: {}, revision: 1, homeBottomRows: 3, expired: { sessionID: "ses_gone" } }
  const claims: (typeof kept)[] = []
  const expiry = { notify: () => {} }
  const claim = spyOn(InstantPrompt, "claim").mockImplementation((target) => (target && !target.occupied ? claims.shift() : undefined))
  const watch = spyOn(InstantPrompt, "onUnclaimed").mockImplementation((notify) => {
    expiry.notify = notify
    return () => {}
  })
  try {
    await whileRunning({ home: true }, async (rig) => {
      claims.push(kept)
      await rig.input.typeText("mine")
      await rig.advance(0)
      expiry.notify()
      expect(rig.api.prompt.read().input).toBe("mine")
      expect(claims).toHaveLength(1)
      await empty(rig)
      expiry.notify()
      await shows(rig, TuiLayout.StartupNotice.elsewhere)
      expect(rig.api.prompt.read().input).toBe(kept.text)
      expect(rig.prompts).toHaveLength(0)
      await empty(rig)
    })
  } finally {
    claim.mockRestore()
    watch.mockRestore()
  }
})

test.each([
  { choice: "an agent that is gone", agent: "gone", refused: true },
  { choice: "an agent with its own model", agent: "deep", refused: false },
])("a draft handed over without an Enter says when its choice is not available: $choice", async ({ agent, refused }) => {
  const draft = { ...drafted("think about it"), profile: { agent } }
  await handedOver({ draft, secondAgent: true }, async (rig, commit) => {
    expect(await commit(false)).toBe("accepted")
    if (refused) await shows(rig, TuiLayout.StartupNotice.unavailable)
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect((await rig.show()).includes(TuiLayout.StartupNotice.unavailable)).toBe(refused)
    expect(rig.prompts).toHaveLength(0)
    // Typing on leaves the notice, or it could come and go between two keys. Sending ends it.
    rig.input.pressKey("x")
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect((await rig.show()).includes(TuiLayout.StartupNotice.unavailable)).toBe(refused)
    rig.input.pressEnter()
    expect((await rig.post()).sent).toMatchObject({ agent: refused ? "build" : "deep" })
    await hides(rig, TuiLayout.StartupNotice.unavailable)
  })
})

test.each([
  ["another text is put into the prompt", (rig: StartupRig) => {
    const { generation, sha256, partsSha256 } = rig.api.prompt.snapshot()
    expect(rig.api.prompt.replace({ generation, sha256, partsSha256, correlationId: "other", text: "another text" }).status).toBe("accepted")
  }],
  ["the prompt is emptied", (rig: StartupRig) => rig.api.keymap.dispatchCommand("prompt.clear")],
  ["another agent is picked", (rig: StartupRig) => rig.input.pressTab()],
] as const)("the notice that a choice is not available ends once %s", async (_, act) => {
  await handedOver({ draft: { ...drafted("think about it"), profile: { agent: "gone" } }, secondAgent: true }, async (rig, commit) => {
    expect(await commit(false)).toBe("accepted")
    await shows(rig, TuiLayout.StartupNotice.unavailable)
    act(rig)
    await hides(rig, TuiLayout.StartupNotice.unavailable)
    expect(rig.prompts).toHaveLength(0)
  })
})

test("an Enter handed over with a choice that is not available says only that nothing was submitted", async () => {
  await handedOver({ draft: { ...drafted("send it"), profile: { agent: "gone" } }, hydrate: true }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(true)).toBe("accepted")
    await history.answer(Response.json([]))
    await shows(rig, TuiLayout.StartupNotice.changed)
    expect(await rig.show()).not.toContain(TuiLayout.StartupNotice.unavailable)
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a permission between an early Enter and a refused agent does not hide the refusal", async () => {
  await handedOver({ draft: { ...drafted("on the agent I chose"), profile: { agent: "gone" } }, hydrate: true }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(false)).toBe("accepted")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    await answerPermission(rig)
    await shows(rig, TuiLayout.StartupNotice.interrupted)
    await history.answer(Response.json([]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.changed)
    expect(rig.prompts).toHaveLength(0)
    // Told now, the person sends on the agent shown.
    rig.input.pressEnter()
    expect((await rig.post()).sent).toMatchObject({ agent: "build" })
  })
})

test("a permission while slash text waits for the commands keeps the refused agent", async () => {
  const commands = Promise.withResolvers<Response>()
  const draft = { ...drafted("/tmp/foo is full"), profile: { agent: "gone" } }
  await handedOver({ draft, hydrate: true, commands: () => commands.promise }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(false)).toBe("accepted")
    rig.input.pressEnter()
    await history.answer(Response.json([]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    await answerPermission(rig)
    await shows(rig, TuiLayout.StartupNotice.interrupted)
    commands.resolve(Response.json([]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.changed)
    expect(rig.prompts).toHaveLength(0)
    rig.input.pressEnter()
    expect((await rig.post()).sent).toMatchObject({ agent: "build" })
  })
})

test("Escape on slash text waiting for the commands says that the chosen agent was refused", async () => {
  const commands = Promise.withResolvers<Response>()
  const draft = { ...drafted("/tmp/foo is full"), profile: { agent: "gone" } }
  await handedOver({ draft, hydrate: true, commands: () => commands.promise }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(false)).toBe("accepted")
    rig.input.pressEnter()
    await history.answer(Response.json([]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    await shows(rig, TuiLayout.StartupNotice.queued)
    rig.input.pressKey(ESCAPE)
    await shows(rig, TuiLayout.StartupNotice.unavailable)
    commands.resolve(Response.json([]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect(rig.prompts).toHaveLength(0)
    rig.input.pressEnter()
    expect((await rig.post()).sent).toMatchObject({ agent: "build" })
  })
})

test("a permission keeps the notice that a choice is not available", async () => {
  await handedOver({ draft: { ...drafted("think about it"), profile: { agent: "gone" } } }, async (rig, commit) => {
    expect(await commit(false)).toBe("accepted")
    await shows(rig, TuiLayout.StartupNotice.unavailable)
    await answerPermission(rig)
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    await shows(rig, TuiLayout.StartupNotice.unavailable)
    expect(rig.prompts).toHaveLength(0)
  })
})

test("with --continue, text that expired before the latest session was known is at home there", async () => {
  await takenOver({ text: "for the latest", sessionID, expired: { sessionID: undefined } }, async (rig) => {
    const history = await rig.history()
    await shows(rig, TuiLayout.StartupNotice.interrupted)
    await history.answer(Response.json([]))
  })
})

test("a refused choice stays announced while the person types through the end of loading", async () => {
  await handedOver({ draft: { ...drafted("typing"), profile: { agent: "gone" } }, hydrate: true }, async (rig) => {
    const history = await rig.history()
    rig.input.pressKey("a")
    await history.answer(Response.json([]))
    await shows(rig, TuiLayout.StartupNotice.unavailable)
    rig.input.pressKey("b")
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    expect(rig.api.prompt.read().input).toBe("typingab")
    await shows(rig, TuiLayout.StartupNotice.unavailable)
    expect(rig.prompts).toHaveLength(0)
  })
})

test.each([true, false])("a permission after a handed-over agent was applied leaves it on, with an Enter waiting: %p", async (waiting) => {
  const commands = Promise.withResolvers<Response>()
  const draft = { ...drafted(waiting ? "/tmp/foo is full" : "on deep"), profile: { agent: "deep" } }
  const session = async () => (await recorded()).clone()
  await handedOver({ draft, hydrate: true, secondAgent: true, session, commands: () => commands.promise }, async (rig, commit) => {
    const history = await rig.history()
    expect(await commit(false)).toBe("accepted")
    if (waiting) rig.input.pressEnter()
    await history.answer(Response.json([]))
    await shows(rig, "Deep · Other")
    if (waiting) await shows(rig, TuiLayout.StartupNotice.queued)
    await answerPermission(rig)
    if (waiting) await shows(rig, TuiLayout.StartupNotice.interrupted)
    commands.resolve(Response.json([]))
    for (let turns = 0; turns < 20; turns++) await rig.advance(0)
    await shows(rig, "Deep · Other")
    rig.input.pressEnter()
    expect((await rig.post()).sent).toMatchObject({ agent: "deep", model: { modelID: "other" } })
  })
})

test("a handed-over Enter whose file events come late, and twice, sends the prompt once", async () => {
  const silent = Object.assign(new EventEmitter(), { close() {}, ref() { return silent }, unref() { return silent } })
  const listeners: ((event: string, name: string) => void)[] = []
  const watch = spyOn(fs, "watch").mockImplementation(((_dir: string, _options: object, listener: (typeof listeners)[number]) => {
    listeners.push(listener)
    return silent
  }) as unknown as typeof fs.watch)
  const report = () => listeners.forEach((listener) => {
    listener("rename", "startup-draft.request.json")
    listener("rename", "startup-draft.request.json")
  })
  try {
    await handedOver({ draft: drafted("send me once") }, async (rig, commit) => {
      expect(listeners.length).toBeGreaterThan(0)
      report()
      expect(await commit(true)).toBe("accepted")
      report()
      const post = await rig.post()
      expect(typed(post.sent)?.text).toBe("send me once")
      report()
      await post.answer(Response.json(stored(post.sent)))
      for (let turns = 0; turns < 20; turns++) await rig.advance(0)
      expect(rig.prompts).toHaveLength(1)
      expect(rig.api.prompt.read().input).toBe("")
    })
  } finally {
    watch.mockRestore()
  }
})

test.each([
  { state: "untouched", edited: false },
  { state: "edited here", edited: true },
])("a handover Vibeterm gives up on says that the draft was not submitted, $state", async ({ edited }) => {
  await handedOver({ draft: drafted("never committed") }, async (rig, _commit, { directory, ended }) => {
    if (edited) rig.input.pressKey("x")
    await rm(directory, { recursive: true })
    await reaches(rig, "the end of the handover", ended)
    if (edited) {
      await rig.advance(0)
      expect(await rig.show()).not.toContain("Not submitted")
      return
    }
    await shows(rig, TuiLayout.StartupNotice.unconfirmed)
    expect(rig.prompts).toHaveLength(0)
    rig.input.pressEnter()
    expect(typed((await rig.post()).sent)?.text).toBe("never committed")
  })
})
