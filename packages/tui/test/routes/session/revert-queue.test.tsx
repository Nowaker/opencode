import { expect, setDefaultTimeout, test } from "bun:test"
import { revertPath, session, sessionID, unrevertPath, withApp, type Rig } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const UNDO = "\x18u"
const REDO = "\x18r"
const abortPath = `/session/${sessionID}/abort`
const refusal = () => json({ message: "engine refused" }, { status: 409 })
const confirmed = { messageID: "msg_0003", snapshot: "stored-files" }

async function pressAndCapture(rig: Rig, key: string) {
  await rig.press(key)
  await new Promise<void>((resolve) => setImmediate(resolve))
  return [rig.posts(revertPath), rig.posts(unrevertPath)]
}

test("a refused queued file undo leaves the HTTP-confirmed snapshot available to partial redo before the event arrives", async () => {
  await withApp({
    width: 100,
    history: (_url, rows) => json([...rows, {
      info: { ...rows[2].info, id: "msg_0005", time: { created: rows[2].info.time.created + 6 } },
      parts: [{ ...rows[2].parts[0], id: "prt_0005", messageID: "msg_0005", text: "third question" }],
    }]),
  }, async (rig) => {
    await rig.ready("third question")
    rig.updated({ messageID: "msg_0005", snapshot: "initial-files" })
    await rig.until("the original cut", () => rig.api.state.session.get(sessionID)?.revert?.messageID === "msg_0005")
    const first = rig.gate(revertPath)
    const second = rig.gate(revertPath)
    const redo = rig.gate(revertPath)
    try {
      rig.api.keymap.dispatchCommand("session.undo.files")
      await rig.until("the first file undo", () => rig.posts(revertPath) === 1)
      rig.api.keymap.dispatchCommand("session.undo.files")
      await new Promise<void>((resolve) => setImmediate(resolve))
      const beforeConfirmation = rig.posts(revertPath)
      first.resolve(json({ ...session, revert: confirmed }))
      await rig.until("the second file undo", () => rig.posts(revertPath) === 2)
      second.resolve(refusal())
      await rig.until("the second undo refusal", () => rig.frame().includes("engine refused"))
      await rig.press(REDO)
      await rig.until("the redo request", () => rig.posts(revertPath) + rig.posts(unrevertPath) === 3)
      expect({ beforeConfirmation, reverts: rig.bodies(revertPath), unreverts: rig.posts(unrevertPath) }).toMatchObject({
        beforeConfirmation: 1,
        reverts: [
          { messageID: "msg_0003", files: true },
          { messageID: "msg_0001", files: true },
          { messageID: "msg_0005", files: true },
        ],
        unreverts: 0,
      })
      rig.updated(confirmed)
    } finally {
      first.resolve(json({ ...session, revert: confirmed }))
      second.resolve(refusal())
      redo.resolve(json({ ...session, revert: { messageID: "msg_0005", snapshot: confirmed.snapshot } }))
    }
  })
})

test("redo pressed while undo is aborting waits and uses the resulting cut", async () => {
  await withApp({ width: 100, reverted: true }, async (rig) => {
    await rig.ready("reverted")
    rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
    await rig.until("the running turn", () => rig.api.state.session.status(sessionID)?.type === "busy")
    const abort = rig.gate(abortPath)
    const undo = rig.gate(revertPath)
    const redo = rig.gate(revertPath)
    const restoreAll = rig.gate(unrevertPath)
    try {
      await rig.press(UNDO)
      await rig.until("the abort request", () => rig.posts(abortPath) === 1)
      const duringAbort = await pressAndCapture(rig, REDO)
      expect(duringAbort).toEqual([0, 0])
      abort.resolve(json(true))
      await rig.until("the first undo request", () => rig.posts(revertPath) === 1)
      undo.resolve(json({ ...session, revert: { messageID: "msg_0001" } }))
      await rig.until("the queued redo", () => rig.posts(revertPath) + rig.posts(unrevertPath) === 2)
      expect(rig.bodies(revertPath)).toMatchObject([
        { messageID: "msg_0001", files: false },
        { messageID: "msg_0003", files: false },
      ])
      expect(rig.posts(unrevertPath)).toBe(0)
    } finally {
      abort.resolve(json(true))
      undo.resolve(json({ ...session, revert: { messageID: "msg_0001" } }))
      redo.resolve(json({ ...session, revert: { messageID: "msg_0003" } }))
      restoreAll.resolve(json(session))
    }
  })
})

test("a failed undo lets the next queued undo retry from the previous confirmed cut", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    const first = rig.gate(revertPath)
    const second = rig.gate(revertPath)
    try {
      await rig.press(UNDO)
      await rig.until("the first undo request", () => rig.posts(revertPath) === 1)
      const beforeRefusal = await pressAndCapture(rig, UNDO)
      first.resolve(refusal())
      await rig.until("the second undo request", () => rig.posts(revertPath) === 2)
      expect({ beforeRefusal, reverts: rig.bodies(revertPath) }).toMatchObject({
        beforeRefusal: [1, 0],
        reverts: [{ messageID: "msg_0003", files: false }, { messageID: "msg_0003", files: false }],
      })
    } finally {
      first.resolve(refusal())
      second.resolve(json({ ...session, revert: { messageID: "msg_0003" } }))
    }
  })
})

test("redo warns when the stored cut is absent even when all history is loaded", async () => {
  const rig = await withApp({
    width: 100,
    history: (_url, rows) => json(rows, { headers: { "x-total-count": String(rows.length) } }),
  }, async (rig) => {
    await rig.ready("second answer")
    rig.updated({ messageID: "msg_0000" })
    await rig.until("the missing cut in session state", () =>
      rig.api.state.session.get(sessionID)?.revert?.messageID === "msg_0000",
    )
    await rig.press(REDO)
    await rig.until("the missing-message warning", () => /reverted message is missing/i.test(rig.frame()))
  })
  expect([rig.posts(revertPath), rig.posts(unrevertPath)]).toEqual([0, 0])
})

test("undo warns about a hidden cut before aborting a running turn", async () => {
  const rig = await withApp({
    width: 100,
    reverted: true,
    config: { transcript: { max_messages: 1, keep_first_prompt: true } },
    history: (url, rows) => {
      const later = {
        info: { ...rows[2].info, id: "msg_0005", time: { created: rows[2].info.time.created + 6 } },
        parts: [{ ...rows[2].parts[0], id: "prt_0005", messageID: "msg_0005", text: "third question" }],
      }
      return json(url.searchParams.get("order") === "asc" ? rows.slice(0, 1) : [later], {
        headers: { "x-total-count": String(rows.length + 1) },
      })
    },
  }, async (rig) => {
    await rig.until("the cropped transcript", () => rig.messageIDs().includes("msg_0005") && rig.api.prompt.snapshot().ready)
    expect(rig.messageIDs()).toEqual(["msg_0001", "msg_0005"])
    expect(rig.api.state.session.get(sessionID)?.revert?.messageID).toBe("msg_0003")
    rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
    await rig.until("the running turn", () => rig.api.state.session.status(sessionID)?.type === "busy")

    const abort = rig.gate(abortPath)
    const revert = rig.gate(revertPath)
    const warning = () => /load all hidden messages/i.test(rig.frame())
    await rig.press(UNDO)
    await rig.until("an undo warning or abort request", () => warning() || rig.posts(abortPath) > 0)
    if (rig.posts(abortPath)) {
      abort.resolve(json(true))
      await rig.until("the unsafe undo request or warning", () => warning() || rig.posts(revertPath) > 0)
      revert.resolve(json({ ...session, revert: { messageID: "msg_0005" } }))
    }
    expect({ warning: warning(), aborts: rig.posts(abortPath), reverts: rig.bodies(revertPath) }).toEqual({
      warning: true,
      aborts: 0,
      reverts: [],
    })
  })
  expect([rig.posts(abortPath), rig.posts(revertPath)]).toEqual([0, 0])
})

test.each([
  { name: "the first row below the divider", limit: 3, cut: "msg_0003", loaded: ["msg_0001", "msg_0003", "msg_0004", "msg_0005"], target: undefined },
  { name: "below only an answer after the divider", limit: 2, cut: "msg_0005", loaded: ["msg_0001", "msg_0004", "msg_0005"], target: undefined },
  { name: "below a loaded prompt after the divider", limit: 3, cut: "msg_0005", loaded: ["msg_0001", "msg_0003", "msg_0004", "msg_0005"], target: "msg_0003" },
])("undo chooses a prompt without crossing a hidden gap when the cut is $name", async ({ limit, cut, loaded, target }) => {
  const rig = await withApp({
    width: 100,
    config: { transcript: { max_messages: limit, keep_first_prompt: true } },
    history: (url, rows) => {
      const all = [...rows, {
        info: { ...rows[2].info, id: "msg_0005", time: { created: rows[2].info.time.created + 6 } },
        parts: [{ ...rows[2].parts[0], id: "prt_0005", messageID: "msg_0005", text: "third question" }],
      }]
      return json(url.searchParams.get("order") === "asc" ? all.slice(0, 1) : all.slice(-limit), {
        headers: { "x-total-count": String(all.length) },
      })
    },
  }, async (rig) => {
    await rig.until("the cropped transcript", () => rig.frame().includes("third question") && rig.api.prompt.snapshot().ready)
    expect(rig.messageIDs()).toEqual([...loaded])
    rig.updated({ messageID: cut })
    rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
    await rig.until("the stored cut and running turn", () =>
      rig.api.state.session.get(sessionID)?.revert?.messageID === cut && rig.api.state.session.status(sessionID)?.type === "busy",
    )
    const abort = rig.gate(abortPath)
    const revert = rig.gate(revertPath)
    const warning = () => /load all hidden messages/i.test(rig.frame())
    await rig.press(UNDO)
    await rig.until("an undo warning or abort request", () => warning() || rig.posts(abortPath) > 0)
    if (rig.posts(abortPath)) {
      abort.resolve(json(true))
      await rig.until("the revert request or warning", () => warning() || rig.posts(revertPath) > 0)
      revert.resolve(refusal())
    }
    expect({ warning: warning(), aborts: rig.posts(abortPath), reverts: rig.bodies(revertPath) }).toEqual({
      warning: target === undefined,
      aborts: target === undefined ? 0 : 1,
      reverts: target === undefined ? [] : [{ messageID: target, files: false }],
    })
  })
  expect([rig.posts(abortPath), rig.posts(revertPath)]).toEqual(target === undefined ? [0, 0] : [1, 1])
})
