import { expect, setDefaultTimeout, test } from "bun:test"
import { json } from "../../fixture/tui-sdk"
import { revertPath, session, unrevertPath, withApp, type Rig } from "../../fixture/apply-revert"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const UNDO = "\x18u"
const REDO = "\x18r"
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

/** Presses the undo or redo key and lets the server store that the session is reverted to `messageID`. */
async function step(rig: Rig, key: string, messageID: string) {
  const sent = rig.posts(revertPath)
  const reverted = rig.gate(revertPath)
  await rig.press(key)
  await rig.until("the revert request", () => rig.posts(revertPath) === sent + 1)
  expect(rig.bodies(revertPath).at(-1)).toEqual({ messageID, files: false })
  rig.updated({ messageID })
  reverted.resolve(json({ ...session, revert: { messageID } }))
  await rig.until("the revert card", () => rig.frame().includes("reverted") && rig.api.prompt.snapshot().ready)
}

/** Presses the redo key that brings back everything still reverted, the last of it being `shown`. */
async function redoAll(rig: Rig, shown: string) {
  const restored = rig.gate(unrevertPath)
  await rig.press(REDO)
  await rig.until("the redo request", () => rig.posts(unrevertPath) === 1)
  rig.updated(undefined)
  restored.resolve(json(session))
  await rig.until("the messages to come back", () => rig.frame().includes(shown) && !rig.frame().includes("reverted"))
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
