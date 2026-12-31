import { expect, setDefaultTimeout, test } from "bun:test"
import { json } from "../../fixture/tui-sdk"
import { ENTER, forkID, revertPath, session, sessionID, unrevertPath, withApp, type Rig } from "../../fixture/apply-revert"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const UNDO = "\x18u"
const REDO = "\x18r"
const abortPath = `/session/${sessionID}/abort`
const image = {
  type: "file" as const,
  mime: "image/png",
  filename: "shot.png",
  url: "data:image/png;base64,AA==",
  source: { type: "file" as const, path: "shot.png", text: { start: 13, end: 22, value: "[Image 1]" } },
}

type History = NonNullable<Parameters<typeof withApp>[0]["history"]>
type Stored = Parameters<History>[1]

/** The second question sent again as a linked row, with its answer, and `later` turns after it. */
const resubmitted =
  (later: (messages: Stored) => object[] = () => []): History =>
  (_url, messages) => {
    const time = (at: number) => ({ created: 1_700_000_000_000 + at, completed: 1_700_000_000_001 + at })
    return json([
      ...messages,
      { info: { ...messages[2].info, id: "msg_0005", time: time(10), resubmittedFrom: "msg_0003" }, parts: [] },
      {
        info: { ...messages[3].info, id: "msg_0006", parentID: "msg_0005", time: time(12) },
        parts: [{ ...messages[3].parts[0], id: "prt_0006", messageID: "msg_0006", text: "resubmitted answer" }],
      },
      ...later(messages),
    ])
  }

const refusal = () => json({ message: "engine refused" }, { status: 409 })
const revertedTo = (messageID: string) => json({ ...session, revert: { messageID } })

/** A read that starts after an answer was sent comes back after the TUI took that answer in. */
const settled = (rig: Rig) => rig.api.client.session.get({ sessionID })

/** Presses `key` and returns the held request once it is out, with the composer still as it was before the key. */
async function hold(rig: Rig, key: string, path: string) {
  const before = rig.draft()
  const sent = rig.posts(path)
  const held = rig.gate(path)
  await rig.press(key)
  await rig.until("the request", () => rig.posts(path) === sent + 1)
  expect(rig.draft()).toEqual(before)
  return held
}

/** Presses the undo or redo key and lets the server store that the session is reverted to `messageID`. */
async function step(rig: Rig, key: string, messageID: string) {
  const held = await hold(rig, key, revertPath)
  expect(rig.bodies(revertPath).at(-1)).toEqual({ messageID, files: false })
  rig.updated({ messageID })
  held.resolve(revertedTo(messageID))
  await settled(rig)
  await rig.until("the revert card", () => rig.frame().includes("reverted") && rig.api.prompt.snapshot().ready)
}

/** Presses the redo key that brings back everything still reverted, the last of it being `shown`. */
async function redoAll(rig: Rig, shown: string) {
  const held = await hold(rig, REDO, unrevertPath)
  rig.updated(undefined)
  held.resolve(json(session))
  await settled(rig)
  await rig.until("the messages to come back", () => rig.frame().includes(shown) && !rig.frame().includes("reverted"))
}

async function busy(rig: Rig) {
  rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
  await rig.until("the running turn", () => rig.api.state.session.status(sessionID)?.type === "busy")
}

test("undo and redo of a resubmitted row leave the composer's text and attachments alone", async () => {
  await withApp({ width: 100, history: resubmitted() }, async (rig) => {
    await rig.ready("resubmitted answer")
    rig.setDraft("my own draft [Image 1] ", [image])
    const draft = rig.draft()
    expect(rig.api.prompt.read().parts).toEqual([image])

    await step(rig, UNDO, "msg_0005")
    expect(rig.frame()).not.toContain("resubmitted answer")
    expect(rig.draft()).toEqual(draft)

    await redoAll(rig, "resubmitted answer")
    expect(rig.draft()).toEqual(draft)
    expect(rig.api.prompt.read().parts).toEqual([image])
  })
})

test("redo of a resubmitted row alone keeps what was written since the undo", async () => {
  await withApp({ width: 100, history: resubmitted() }, async (rig) => {
    await rig.ready("resubmitted answer")
    await step(rig, UNDO, "msg_0005")
    rig.setDraft("my own draft [Image 1] ", [image])
    const draft = rig.draft()
    await redoAll(rig, "resubmitted answer")
    expect(rig.draft()).toEqual(draft)
  })
})

test("undo puts an ordinary prompt in the composer, and the last redo clears it", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("my own draft [Image 1] ", [image])
    await step(rig, UNDO, "msg_0003")
    expect(rig.draft().input).toBe("second question")
    expect(rig.api.prompt.snapshot().parts).toBe(0)
    await step(rig, UNDO, "msg_0001")
    expect(rig.draft().input).toBe("first question")
    await step(rig, REDO, "msg_0003")
    expect(rig.draft().input).toBe("first question")
    await redoAll(rig, "second answer")
    expect(rig.draft().input).toBe("")
  })
})

test("redo from the original prompt to its resubmitted row takes the original's text back out", async () => {
  await withApp({ width: 100, history: resubmitted() }, async (rig) => {
    await rig.ready("resubmitted answer")
    await step(rig, UNDO, "msg_0005")
    await step(rig, UNDO, "msg_0003")
    expect(rig.draft().input).toBe("second question")

    await step(rig, REDO, "msg_0005")
    expect(rig.draft().input).toBe("")
    rig.setDraft("my own draft [Image 1] ", [image])
    const draft = rig.draft()
    await redoAll(rig, "resubmitted answer")
    expect(rig.draft()).toEqual(draft)
  })
})

test("a later prompt's text stays while the resubmitted row before it is undone and redone", async () => {
  const later = (messages: Stored) => [
    {
      info: { ...messages[2].info, id: "msg_0007", time: { created: 1_700_000_000_020 } },
      parts: [{ ...messages[2].parts[0], id: "prt_0007", messageID: "msg_0007", text: "third question" }],
    },
  ]
  await withApp({ width: 100, history: resubmitted(later) }, async (rig) => {
    await rig.ready("third question")
    await step(rig, UNDO, "msg_0007")
    expect(rig.draft().input).toBe("third question")
    await step(rig, UNDO, "msg_0005")
    expect(rig.draft().input).toBe("third question")
    await step(rig, REDO, "msg_0007")
    expect(rig.draft().input).toBe("third question")
    await redoAll(rig, "third question")
    expect(rig.draft().input).toBe("")
  })
})

test("a refused undo keeps the draft that was there", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("my own draft [Image 1] ", [image])
    const draft = rig.draft()
    const held = await hold(rig, UNDO, revertPath)
    held.resolve(refusal())
    await rig.until("the reason", () => rig.frame().includes("engine refused"))
    expect(rig.draft()).toEqual(draft)
  })
})

test("a server that answers without having undone or redone anything leaves the composer alone", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("my own draft [Image 1] ", [image])
    const draft = rig.draft()
    const undo = await hold(rig, UNDO, revertPath)
    undo.resolve(json(session))
    await settled(rig)
    expect(rig.draft()).toEqual(draft)
    rig.updated(undefined)
    await rig.until("the prompt to come back", () => !rig.frame().includes("reverted"))

    await step(rig, UNDO, "msg_0003")
    const redo = await hold(rig, REDO, unrevertPath)
    redo.resolve(revertedTo("msg_0003"))
    await settled(rig)
    expect(rig.draft().input).toBe("second question")
  })
})

test.each(["refuses", "accepts"] as const)("a redo the server %s keeps an undone prompt that was edited", async (answer) => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await step(rig, UNDO, "msg_0003")
    expect(rig.draft().input).toBe("second question")
    rig.setDraft("my own draft [Image 1] ", [image])
    const draft = rig.draft()
    if (answer === "accepts") await redoAll(rig, "second answer")
    if (answer === "refuses") {
      const held = await hold(rig, REDO, unrevertPath)
      held.resolve(refusal())
      await rig.until("the reason", () => rig.frame().includes("engine refused"))
    }
    expect(rig.draft()).toEqual(draft)
  })
})

test.each(["the same", "another"] as const)("redo of a prompt with an image finds %s image under its label", async (found) => {
  const label = { start: 0, end: 9, value: "[Image 1]" }
  const stored = { ...image, source: { ...image.source, text: label } }
  // The composer ends its lines its own way.
  const history: History = (_url, messages) =>
    json(messages.with(2, {
      ...messages[2],
      parts: [
        { ...messages[2].parts[0], text: "[Image 1]\r\nsecond question" },
        { ...messages[2].parts[0], ...stored, id: "prt_0003_file" },
      ],
    }))
  await withApp({ width: 100, history }, async (rig) => {
    await rig.ready("second answer")
    await step(rig, UNDO, "msg_0003")
    expect(rig.draft().input).toBe("[Image 1]\nsecond question")
    expect(rig.api.prompt.snapshot().parts).toBe(1)
    if (found === "another") rig.setDraft(rig.draft().input, [{ ...stored, url: "data:image/png;base64,BB==" }])
    const draft = rig.draft()
    await redoAll(rig, "second answer")
    if (found === "another") expect(rig.draft()).toEqual(draft)
    if (found === "the same") expect(rig.api.prompt.snapshot()).toMatchObject({ inputBytes: 0, parts: 0 })
  })
})

test("a refused redo keeps the undone prompt, and the next one still clears it", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await step(rig, UNDO, "msg_0003")
    const held = await hold(rig, REDO, unrevertPath)
    held.resolve(refusal())
    await rig.until("the reason", () => rig.frame().includes("engine refused"))
    expect(rig.draft().input).toBe("second question")
    await redoAll(rig, "second answer")
    expect(rig.draft().input).toBe("")
  })
})

test.each(["the abort is awaited", "the revert is out"] as const)("text typed while %s stays", async (during) => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("my own draft [Image 1] ", [image])
    await busy(rig)
    const aborting = await hold(rig, UNDO, abortPath)
    if (during === "the abort is awaited") await rig.press("typed")
    const reverting = rig.gate(revertPath)
    aborting.resolve(json(true))
    await rig.until("the revert request", () => rig.posts(revertPath) === 1)
    if (during === "the revert is out") await rig.press("typed")
    reverting.resolve(revertedTo("msg_0003"))
    await settled(rig)
    expect(rig.draft().input).toBe("my own draft [Image 1] typed")
    expect(rig.api.prompt.read().parts).toEqual([image])
  })
})

test.each([
  ["", "second question"],
  [" typed", "my own draft typed"],
])("an undo pressed while a permission stood in for the composer, then %j typed, leaves %j", async (typed, left) => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("my own draft")
    await busy(rig)
    const request = { id: "per_0001", sessionID, permission: "probe", patterns: ["*"], metadata: {}, always: ["*"] }
    rig.emit({ id: "evt_asked", type: "permission.asked", properties: request })
    await rig.until("the permission", () => rig.api.prompt.snapshot().reason === "unmounted")
    const aborting = rig.gate(abortPath)
    await rig.press(UNDO)
    await rig.until("the abort request", () => rig.posts(abortPath) === 1)
    rig.emit({ id: "evt_replied", type: "permission.replied", properties: { sessionID, requestID: request.id, reply: "reject" } })
    await rig.until("the composer back", () => rig.draft().input === "my own draft" && rig.api.prompt.snapshot().focused)
    if (typed) await rig.press(typed)
    const reverting = rig.gate(revertPath)
    aborting.resolve(json(true))
    await rig.until("the revert request", () => rig.posts(revertPath) === 1)
    reverting.resolve(revertedTo("msg_0003"))
    await settled(rig)
    expect(rig.draft().input).toBe(left)
  })
})

test.each(["idle", "busy"] as const)("a refused menu revert keeps the draft while the session is %s", async (state) => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("my own draft [Image 1] ", [image])
    const draft = rig.draft()
    if (state === "busy") await busy(rig)
    await rig.actions("second question")
    const reverted = rig.gate(revertPath)
    await rig.click("Revert messages")
    await rig.until("the revert request", () => rig.posts(revertPath) === 1)
    expect(rig.draft()).toEqual(draft)
    reverted.resolve(refusal())
    await rig.until("the reason", () => rig.frame().includes("engine refused"))
    expect(rig.draft()).toEqual(draft)
  })
})

test.each(["idle", "busy"] as const)("a menu revert keeps what is typed before the answer while the session is %s", async (state) => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    if (state === "busy") await busy(rig)
    await rig.actions("second question")
    const reverted = rig.gate(revertPath)
    await rig.click("Revert messages")
    await rig.until("the menu to close", () => rig.posts(revertPath) === 1 && rig.api.prompt.snapshot().focused)
    await rig.press("typed")
    reverted.resolve(revertedTo("msg_0003"))
    await settled(rig)
    expect(rig.draft().input).toBe("typed")
  })
})

test("a revert from the timeline puts the prompt in once the server confirms it", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("my own draft")
    await rig.palette("Jump to message", true)
    await rig.press(ENTER)
    await rig.until("the timeline", () => rig.filterFocused() && rig.frame().includes("Timeline"))
    await rig.press(ENTER)
    await rig.until("the message menu", () => rig.filterFocused() && rig.frame().includes("Message Actions"))
    const reverted = rig.gate(revertPath)
    await rig.press(ENTER)
    await rig.until("the revert request", () => rig.posts(revertPath) === 1)
    expect(rig.draft().input).toBe("my own draft")
    reverted.resolve(revertedTo("msg_0003"))
    await rig.until("the undone prompt", () => rig.draft().input === "second question")
  })
})

test("two undos pressed before the first answer leave the last one's prompt, which redo clears", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("my own draft")
    const first = await hold(rig, UNDO, revertPath)
    const second = rig.gate(revertPath)
    await rig.press(UNDO)
    expect(rig.posts(revertPath)).toBe(1)
    first.resolve(revertedTo("msg_0003"))
    await rig.until("the queued undo", () => rig.posts(revertPath) === 2)
    await rig.until("the first undone prompt", () => rig.draft().input === "second question")
    rig.updated({ messageID: "msg_0001" })
    second.resolve(revertedTo("msg_0001"))
    await rig.until("the second undone prompt", () => rig.draft().input === "first question")
    await step(rig, REDO, "msg_0003")
    await redoAll(rig, "second answer")
    expect(rig.draft().input).toBe("")
  })
})

test.each(["the abort is awaited", "the revert is out"] as const)("an undo writes nothing to a session opened while %s", async (during) => {
  await withApp({ width: 100 }, async (rig) => {
    const leave = async () => {
      rig.api.route.navigate("session", { sessionID: forkID })
      await rig.until("the other session", () => rig.api.prompt.snapshot().sessionID === forkID && rig.api.prompt.snapshot().ready)
    }
    await rig.ready("second answer")
    rig.setDraft("my own draft")
    await busy(rig)
    const aborting = await hold(rig, UNDO, abortPath)
    if (during === "the abort is awaited") await leave()
    const reverting = rig.gate(revertPath)
    aborting.resolve(json(true))
    // The undo still goes to the session it was pressed in.
    await rig.until("the revert request", () => rig.posts(revertPath) === 1)
    if (during === "the revert is out") await leave()
    reverting.resolve(revertedTo("msg_0003"))
    await settled(rig)
    expect(rig.draft().input).toBe("my own draft")
  })
})

test("redo clears the last undone prompt also after another session was open", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await step(rig, UNDO, "msg_0003")
    await step(rig, UNDO, "msg_0001")
    for (const id of [forkID, sessionID]) {
      rig.api.route.navigate("session", { sessionID: id })
      await rig.until(`the prompt in ${id}`, () => rig.api.prompt.snapshot().sessionID === id && rig.api.prompt.snapshot().ready)
    }
    expect(rig.draft().input).toBe("first question")
    await step(rig, REDO, "msg_0003")
    await redoAll(rig, "second answer")
    expect(rig.draft().input).toBe("")
  })
})

test("redo in a freshly opened tab keeps what was typed there, even when it reads like the undone prompt", async () => {
  await withApp({ width: 100, reverted: true }, async (rig) => {
    await rig.ready("reverted")
    await rig.press("second question")
    expect(rig.draft().input).toBe("second question")
    await redoAll(rig, "second answer")
    expect(rig.draft().input).toBe("second question")
  })
})
