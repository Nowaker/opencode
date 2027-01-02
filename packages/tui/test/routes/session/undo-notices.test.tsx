import { expect, setDefaultTimeout, test } from "bun:test"
import { ENTER, revertPath, session, sessionID, unrevertPath, withApp } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"
import { delivered, omoNotice } from "../../fixture/user-messages"

setDefaultTimeout(60_000)

type Row = { id: string; noReply?: boolean } & (
  | { answer: string }
  | { part: { text: string; synthetic?: boolean; metadata?: Record<string, unknown> } }
)
const typed = (id: string, text: string): Row => ({ id, part: { text } })
const notice = (id: string, noReply = true): Row => ({ id, noReply, part: omoNotice("task result") })
const forwarded = (id: string): Row => ({
  id,
  noReply: false,
  part: delivered({ call: "vibeterm_prompt_session", from_session: "ses_other" }, "from a session"),
})
const answer = (id: string, text: string): Row => ({ id, answer: text })

const withRows = (rows: readonly Row[], body: Parameters<typeof withApp>[1]) =>
  withApp({
    width: 110,
    height: 80,
    history: (_url, [question, reply]) => json(rows.map((row, index) => {
      const time = { created: question.info.time.created + index, completed: question.info.time.created + index }
      const part = { ...question.parts[0], id: `prt_${row.id}`, messageID: row.id }
      if ("answer" in row) return { info: { ...reply.info, id: row.id, time }, parts: [{ ...part, text: row.answer }] }
      return { info: { ...question.info, id: row.id, time, noReply: row.noReply }, parts: [{ ...part, ...row.part }] }
    })),
  }, async (rig) => {
    const latest = rows.findLast((row) => "answer" in row)
    await rig.until("the history and a focused composer", () =>
      rig.messageIDs().length === rows.length && rig.api.prompt.snapshot().focused &&
      !!latest && "answer" in latest && rig.frame().includes(latest.answer))
    await body(rig)
  })

const revertedTo = (messageID: string) => json({ ...session, revert: { messageID } })

const transcript = [
  typed("msg_0001", "first question"),
  answer("msg_0002", "first answer"),
  notice("msg_0003"),
  typed("msg_0004", "second question"),
  answer("msg_0005", "stopped here"),
  notice("msg_0006"),
  notice("msg_0007", false),
  answer("msg_0008", "about the notice"),
]

test.each([
  ["ctrl+x u", "\x18u", false],
  ["/undo", "/undo", false],
  ["/undo-messages", "/undo-messages", false],
  ["/undo-files", "/undo-files", true],
])("%s goes back to the last prompt over the notices behind it", async (_name, keys, files) => {
  const rig = await withRows(transcript, async (rig) => {
    const reverting = rig.gate(revertPath)
    await rig.press(keys)
    if (keys.startsWith("/")) {
      await rig.until("the command menu", () => rig.frame().includes("Undo previous message"))
      await rig.press(ENTER)
    }
    await rig.until("the undo", () => rig.posts(revertPath) === 1)
    reverting.resolve(revertedTo("msg_0004"))
    await rig.until("the prompt in the composer", () => rig.draft().input === "second question")
  })
  expect(rig.bodies(revertPath)).toEqual([{ messageID: "msg_0004", files }])
})

test("a second undo passes the notice between two prompts", async () => {
  const rig = await withRows(transcript, async (rig) => {
    rig.updated({ messageID: "msg_0004" })
    await rig.until("the open undo", () => rig.api.state.session.get(sessionID)?.revert?.messageID === "msg_0004")
    const reverting = rig.gate(revertPath)
    await rig.press("\x18u")
    await rig.until("the undo", () => rig.posts(revertPath) === 1)
    reverting.resolve(revertedTo("msg_0001"))
  })
  expect(rig.bodies(revertPath)).toEqual([{ messageID: "msg_0001", files: false }])
})

test("a prompt another session started a turn with is a step of its own", async () => {
  const rows = [typed("msg_0001", "first question"), answer("msg_0002", "first answer"), forwarded("msg_0003"), answer("msg_0004", "done"), notice("msg_0005")]
  const rig = await withRows(rows, async (rig) => {
    const first = rig.gate(revertPath)
    await rig.press("\x18u")
    await rig.until("the first undo", () => rig.posts(revertPath) === 1)
    first.resolve(revertedTo("msg_0003"))
    await rig.until("only what the session wrote", () => rig.draft().input === "from a session")
    rig.updated({ messageID: "msg_0003" })
    await rig.until("the stored undo", () => rig.api.state.session.get(sessionID)?.revert?.messageID === "msg_0003")
    const second = rig.gate(revertPath)
    await rig.press("\x18u")
    await rig.until("the second undo", () => rig.posts(revertPath) === 2)
    second.resolve(revertedTo("msg_0001"))
  })
  expect(rig.bodies(revertPath).map((body) => body.messageID)).toEqual(["msg_0003", "msg_0001"])
})

test("redo takes the same steps forward", async () => {
  const rig = await withRows(transcript, async (rig) => {
    rig.updated({ messageID: "msg_0001" })
    await rig.until("the open undo", () => rig.api.state.session.get(sessionID)?.revert?.messageID === "msg_0001")
    const reverting = rig.gate(revertPath)
    await rig.press("\x18r")
    await rig.until("the first redo", () => rig.posts(revertPath) === 1)
    reverting.resolve(revertedTo("msg_0004"))
    rig.updated({ messageID: "msg_0004" })
    await rig.until("the stored redo", () => rig.api.state.session.get(sessionID)?.revert?.messageID === "msg_0004")
    const restoring = rig.gate(unrevertPath)
    await rig.press("\x18r")
    await rig.until("the last redo", () => rig.posts(unrevertPath) + rig.posts(revertPath) === 2)
    restoring.resolve(json(session))
  })
  expect(rig.bodies(revertPath)).toEqual([{ messageID: "msg_0004", files: false }])
  expect(rig.posts(unrevertPath)).toBe(1)
})

test.each([["idle"], ["busy"]] as const)("a session with only notices says that there is no prompt to undo (%s)", async (type) => {
  const abortPath = `/session/${sessionID}/abort`
  const rig = await withRows([notice("msg_0001", false), answer("msg_0002", "about the notice"), notice("msg_0003")], async (rig) => {
    rig.emit({ id: "evt_status", type: "session.status", properties: { sessionID, status: { type } } })
    await rig.until("the status", () => rig.api.state.session.status(sessionID)?.type === type)
    await rig.press("\x18u")
    await rig.until("the message or a request", () =>
      rig.frame().includes("No prompt to undo") || rig.posts(revertPath) + rig.posts(abortPath) > 0)
    expect(rig.frame()).toContain("No prompt to undo")
    expect(rig.draft().input).toBe("")
  })
  expect(rig.posts(revertPath) + rig.posts(abortPath)).toBe(0)
})
