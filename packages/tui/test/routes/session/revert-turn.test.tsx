import { expect, setDefaultTimeout, spyOn, test } from "bun:test"
import { forkID, revertPath, session, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"
import { REVERT_WAIT_MS } from "../../../src/routes/session/revert-queue"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const UNDO = "\x18u"
const abortPath = `/session/${sessionID}/abort`
const revertedTo = (messageID: string) => json({ ...session, revert: { messageID } })
const saysAnotherTurn = (rig: Rig) => /another turn/i.test(rig.frame())

async function report(rig: Rig, type: "busy" | "idle", also = () => true) {
  rig.emit({ id: crypto.randomUUID(), type: "session.status", properties: { sessionID, status: { type } } })
  await rig.until(`the ${type} status`, () => rig.api.state.session.status(sessionID)?.type === type && also())
}

/** A prompt from elsewhere, such as Portal, that the server starts a turn for. */
async function nextTurn(rig: Rig) {
  const time = { created: session.time.created + 10 }
  const info = { id: "msg_0005", sessionID, role: "user" as const, agent: "build", model: { providerID: "test", modelID: "model" }, time }
  const part = { id: "prt_0005", sessionID, messageID: "msg_0005", type: "text" as const, text: "third question" }
  rig.emit({ id: "evt_message", type: "message.updated", properties: { sessionID, info } })
  rig.emit({ id: "evt_part", type: "message.part.updated", properties: { sessionID, part, time: time.created } })
  // Off screen, only the status makes the rig look again; events are taken in the order they came.
  await report(rig, "busy", () => rig.messageIDs().includes("msg_0005"))
}

// A reconnect can miss the idle status, and a turn that goes on after an unpause has no prompt of its own.
test.each([
  { idle: "seen", prompt: "a new" },
  { idle: "missed", prompt: "a new" },
  { idle: "seen", prompt: "no new" },
])("a second undo leaves the next turn alone once the session was left: idle $idle, $prompt prompt", async ({ idle, prompt }) => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await report(rig, "busy")
    const abort = rig.gate(abortPath)
    const first = rig.gate(revertPath)
    await rig.press(UNDO + UNDO)
    await rig.until("the abort request", () => rig.posts(abortPath) === 1)
    abort.resolve(json(true))
    await rig.until("the first undo", () => rig.posts(revertPath) === 1)
    rig.api.route.navigate("session", { sessionID: forkID })
    await rig.until("the other session", () => rig.api.prompt.snapshot().sessionID === forkID && rig.api.prompt.snapshot().ready)
    if (idle === "seen") await report(rig, "idle")
    await (prompt === "a new" ? nextTurn(rig) : report(rig, "busy"))

    const wrongAbort = rig.gate(abortPath)
    first.resolve(revertedTo("msg_0003"))
    await rig.until("the second undo to act or say why not", () => rig.posts(abortPath) === 2 || saysAnotherTurn(rig))
    const seen = { aborts: rig.posts(abortPath), reverts: rig.bodies(revertPath).length, said: saysAnotherTurn(rig) }
    wrongAbort.resolve(json(true))
    expect(seen).toEqual({ aborts: 1, reverts: 1, said: true })
  })
})

test("an undo already queued before leaving still targets its session if no new turn starts", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await report(rig, "busy")
    const abort = rig.gate(abortPath)
    const first = rig.gate(revertPath)
    const second = rig.gate(revertPath)
    await rig.press(UNDO + UNDO)
    await rig.until("the abort request", () => rig.posts(abortPath) === 1)
    abort.resolve(json(true))
    await rig.until("the first undo", () => rig.posts(revertPath) === 1)
    rig.api.route.navigate("session", { sessionID: forkID })
    await rig.until("the other session", () => rig.api.prompt.snapshot().sessionID === forkID && rig.api.prompt.snapshot().ready)
    rig.setDraft("draft in the other session")
    first.resolve(revertedTo("msg_0003"))
    await rig.until("the queued undo for the original session", () => rig.posts(revertPath) === 2)
    expect(rig.bodies(revertPath)).toEqual([
      { messageID: "msg_0003", files: false },
      { messageID: "msg_0001", files: false },
    ])
    second.resolve(json({ ...session, revert: { messageID: "msg_0001", diff: "confirmed" } }))
    await rig.until("the queued undo was confirmed", () => rig.api.state.session.get(sessionID)?.revert?.diff === "confirmed")
    expect(rig.posts(abortPath)).toBe(1)
    expect(rig.draft().input).toBe("draft in the other session")
  })
})

test("an undo pressed while nothing ran does not stop a turn that began since", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await report(rig, "idle")
    const first = rig.gate(revertPath)
    await rig.press(UNDO + UNDO)
    await rig.until("the first undo", () => rig.posts(revertPath) === 1)
    expect(rig.posts(abortPath)).toBe(0)
    await nextTurn(rig)

    const wrongAbort = rig.gate(abortPath)
    first.resolve(revertedTo("msg_0003"))
    await rig.until("the second undo to act or say why not", () => rig.posts(abortPath) === 1 || saysAnotherTurn(rig))
    const seen = { aborts: rig.posts(abortPath), reverts: rig.bodies(revertPath).length, said: saysAnotherTurn(rig) }
    wrongAbort.resolve(json(true))
    expect(seen).toEqual({ aborts: 0, reverts: 1, said: true })
  })
})

test("two undos pressed in one turn stop it once and take two steps, though its idle status comes late", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await report(rig, "busy")
    const abort = rig.gate(abortPath)
    const first = rig.gate(revertPath)
    const second = rig.gate(revertPath)
    // Answered at once, so that a second abort does not hold the second step back.
    rig.gate(abortPath).resolve(json(true))
    await rig.press(UNDO + UNDO)
    await rig.until("the abort request", () => rig.posts(abortPath) === 1)
    abort.resolve(json(true))
    await rig.until("the first undo", () => rig.posts(revertPath) === 1)
    first.resolve(revertedTo("msg_0003"))
    await rig.until("the second undo", () => rig.posts(revertPath) === 2)
    expect({ aborts: rig.posts(abortPath), reverts: rig.bodies(revertPath) }).toEqual({
      aborts: 1,
      reverts: [{ messageID: "msg_0003", files: false }, { messageID: "msg_0001", files: false }],
    })
    await report(rig, "idle")
    rig.updated({ messageID: "msg_0001" })
    second.resolve(revertedTo("msg_0001"))
    await rig.until("the second undone prompt", () => rig.draft().input === "first question")
    expect(saysAnotherTurn(rig)).toBe(false)
  })
})

test("an undo pressed in the next turn stops that one", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await report(rig, "busy")
    rig.gate(abortPath).resolve(json(true))
    rig.gate(revertPath).resolve(revertedTo("msg_0003"))
    await rig.press(UNDO)
    await rig.until("the first undone prompt", () => rig.draft().input === "second question")
    // The next prompt makes the undo permanent.
    rig.updated(undefined)
    await report(rig, "idle")
    await nextTurn(rig)

    rig.gate(abortPath).resolve(json(true))
    rig.gate(revertPath).resolve(revertedTo("msg_0005"))
    await rig.press(UNDO)
    await rig.until("the next undone prompt", () => rig.draft().input === "third question")
    expect(rig.posts(abortPath)).toBe(2)
  })
})

test("a failed abort leaves the turn to the next undo", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await report(rig, "busy")
    rig.gate(abortPath).resolve(json({ message: "abort failed" }, { status: 500 }))
    rig.gate(revertPath).resolve(json({ message: "engine refused" }, { status: 409 }))
    rig.gate(abortPath).resolve(json(true))
    rig.gate(revertPath).resolve(revertedTo("msg_0003"))
    await rig.press(UNDO + UNDO)
    await rig.until("the undone prompt", () => rig.draft().input === "second question")
    expect(rig.posts(abortPath)).toBe(2)
  })
})

test("an abort that is never answered drops the queued undo and leaves the turn to the next press", async () => {
  await withApp({ width: 110 }, async (rig) => {
    await rig.ready("second answer")
    await report(rig, "busy")
    const unanswered = rig.gate(abortPath)
    const set = globalThis.setTimeout
    const waits: (() => void)[] = []
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(new Proxy(set, {
      apply(target, receiver, [callback, delay, ...args]: unknown[]) {
        if (delay === REVERT_WAIT_MS && typeof callback === "function") waits.push(() => callback(...args))
        return Reflect.apply(target, receiver, [callback, delay, ...args])
      },
    }))
    try {
      await rig.press(UNDO + UNDO)
      await rig.until("the abort request", () => rig.posts(abortPath) === 1)
      waits.at(-1)?.()
      await rig.until("the timeout", () => rig.frame().includes("Revert result is unknown; queued steps dropped."))
      expect([rig.posts(abortPath), rig.posts(revertPath)]).toEqual([1, 0])

      rig.gate(abortPath).resolve(json(true))
      rig.gate(revertPath).resolve(revertedTo("msg_0003"))
      await rig.press(UNDO)
      await rig.until("the undone prompt", () => rig.draft().input === "second question")
      expect([rig.posts(abortPath), rig.posts(revertPath)]).toEqual([2, 1])
    } finally {
      timer.mockRestore()
      unanswered.resolve(json(true))
    }
  })
})
