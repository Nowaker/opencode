import { expect, setDefaultTimeout, test } from "bun:test"
import { revertPath, session, sessionID, unrevertPath, withApp, type Rig } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const REDO = "\x18r"
type History = NonNullable<Parameters<typeof withApp>[0]["history"]>
type StoredRow = Parameters<History>[1][number]

function laterPrompt(original: StoredRow, id: string, offset: number) {
  return {
    info: { ...original.info, id, time: { created: original.info.time.created + offset } },
    parts: [{ ...original.parts[0], id: `prt_${id}`, messageID: id, text: `prompt ${id}` }],
  }
}

async function readyAtCut(rig: Rig, messageID: string) {
  await rig.until(`the hydrated revert at ${messageID}`, () =>
    rig.frame().includes("reverted") &&
    rig.api.prompt.snapshot().ready &&
    rig.api.state.session.get(sessionID)?.revert?.messageID === messageID,
  )
}

test("redo stops at the next prompt in transcript order, even when its ID sorts before the cut", async () => {
  await withApp({
    width: 100,
    reverted: true,
    history: (_url, rows) => json([...rows, laterPrompt(rows[2], "msg_0000", 6), laterPrompt(rows[2], "msg_0005", 7)]),
  }, async (rig) => {
    await rig.ready("reverted")
    expect(rig.messageIDs()).toEqual(["msg_0001", "msg_0002", "msg_0003", "msg_0004", "msg_0000", "msg_0005"])
    const request = rig.gate(revertPath)
    await rig.press(REDO)
    await rig.until("the redo request", () => rig.posts(revertPath) + rig.posts(unrevertPath) !== 0)
    request.resolve(json({ ...session, revert: { messageID: "msg_0000" } }))
    expect(rig.bodies(revertPath)).toMatchObject([{ messageID: "msg_0000", files: false }])
    expect(rig.posts(unrevertPath)).toBe(0)
  })
})

test("redo does not restore all or skip the unloaded next prompt after a pinned cut", async () => {
  const rig = await withApp({
    width: 100,
    config: { transcript: { max_messages: 1, keep_first_prompt: true } },
    history: (url, rows) => json(
      url.searchParams.get("order") === "asc" ? rows.slice(0, 1) : rows.slice(-1),
      { headers: { "x-total-count": String(rows.length) } },
    ),
  }, async (rig) => {
    await rig.until("the pinned prompt and recent answer", () =>
      rig.frame().includes("first question") && rig.frame().includes("second answer"),
    )
    expect(rig.messageIDs()).toEqual(["msg_0001", "msg_0004"])
    rig.updated({ messageID: "msg_0001" })
    await readyAtCut(rig, "msg_0001")
    await rig.press(REDO)
  })
  expect([rig.posts(unrevertPath), rig.posts(revertPath)]).toEqual([0, 0])
})

test("a second redo waits for the first partial redo and uses its confirmed cut and file snapshot", async () => {
  await withApp({
    width: 100,
    reverted: true,
    history: (_url, rows) => json([...rows, laterPrompt(rows[2], "msg_0005", 6), laterPrompt(rows[2], "msg_0006", 7)]),
  }, async (rig) => {
    await rig.ready("reverted")
    const first = rig.gate(revertPath)
    const second = rig.gate(revertPath)
    const original = { messageID: "msg_0003", snapshot: "original-files" }
    const confirmed = { messageID: "msg_0005", snapshot: "confirmed-files" }
    const next = { messageID: "msg_0006", snapshot: "confirmed-files" }
    rig.updated(original)
    await rig.until("the original file snapshot", () => rig.api.state.session.get(sessionID)?.revert?.snapshot === original.snapshot)

    try {
      await rig.press(REDO)
      await rig.until("the first partial redo", () => rig.posts(revertPath) === 1)
      await rig.press(REDO)
      // Let dispatch and request-body capture finish while the first HTTP response is still held.
      await new Promise<void>((resolve) => setImmediate(resolve))
      const beforeResponse = [rig.bodies(revertPath), rig.bodies(unrevertPath)]

      first.resolve(json({ ...session, revert: confirmed }))
      await rig.until("the queued second partial redo", () => rig.posts(revertPath) + rig.posts(unrevertPath) === 2)
      expect({ beforeResponse, afterResponse: [rig.bodies(revertPath), rig.bodies(unrevertPath)] }).toMatchObject({
        beforeResponse: [[{ messageID: "msg_0005", files: true }], []],
        afterResponse: [[{ messageID: "msg_0005", files: true }, { messageID: "msg_0006", files: true }], []],
      })
    } finally {
      first.resolve(json({ ...session, revert: confirmed }))
      second.resolve(json({ ...session, revert: next }))
    }
  })
})
