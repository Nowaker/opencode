import { expect, setDefaultTimeout, test } from "bun:test"
import { json } from "../../fixture/tui-sdk"
import {
  ENTER,
  applyPath,
  cardText,
  forkID,
  revertPath,
  session,
  sessionID,
  unrevertPath,
  withApp,
  type Rig,
} from "../../fixture/apply-revert"

const promptPath = `/session/${sessionID}/message`

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

test("Revert messages from the message menu, then Apply revert from the keyboard palette", async () => {
  const rig = await withApp({ width: 80, mode: "dark" }, async (rig: Rig) => {
    await rig.ready("second answer")
    await rig.actions("second question")
    const reverted = rig.gate(revertPath)
    await rig.click("Revert messages")
    await rig.until("the optimistic revert card", () => rig.frame().includes("1 message reverted"))
    // The prompt comes back only once the server reverted, and not over what is written in the meantime.
    expect(rig.draft().input).toBe("")
    rig.setDraft("second question, reworded")
    const draft = rig.draft()
    await rig.evidence("palette-80-dark-1-reverted")

    // Applied while the revert request is still out, it waits for the revert to be stored.
    const applied = rig.gate(applyPath)
    await rig.palette("apply revert", true)
    await rig.evidence("palette-80-dark-2-palette")
    await rig.press(ENTER)
    await rig.until("the applying state", () => rig.frame().includes("Applying revert"))
    expect(rig.frame()).not.toContain("Commands")
    expect(rig.posts(applyPath)).toBe(0)
    await rig.evidence("palette-80-dark-3-applying")
    // The composer refuses to submit while the apply runs; Enter neither sends nor clears it.
    expect(rig.api.prompt.snapshot().disabled).toBe(true)
    await rig.press(ENTER)

    rig.updated({ messageID: "msg_0003" })
    reverted.resolve(json({ ...session, revert: { messageID: "msg_0003" } }))
    await rig.until("the apply request after the revert settled", () => rig.posts(applyPath) === 1)
    // The response alone removes nothing: the card stays until the server's events arrive.
    applied.resolve(json(session))
    await rig.until("the apply request to settle", () => !rig.frame().includes("Applying revert"))
    expect(rig.frame()).toContain("1 message reverted")
    expect(rig.messageIDs()).toEqual(["msg_0001", "msg_0002", "msg_0003", "msg_0004"])

    await rig.applied()
    await rig.evidence("palette-80-dark-4-applied")
    expect(rig.messageIDs()).toEqual(["msg_0001", "msg_0002"])
    expect(rig.frame()).not.toContain("second answer")
    expect(rig.draft()).toEqual(draft)
    expect(rig.api.prompt.snapshot().disabled).toBe(false)
  })
  expect([rig.posts(revertPath), rig.posts(applyPath), rig.posts(unrevertPath)]).toEqual([1, 1, 0])
})

test("clicking Apply revert stays off Redo, cannot run twice, and retries after a failure", async () => {
  const rig = await withApp({ width: 40, reverted: true, mode: "light" }, async (rig: Rig) => {
    await rig.ready("1 message reverted")
    rig.setDraft("keep this draft")
    const draft = rig.draft()
    const failed = rig.gate(applyPath)
    await rig.click("Apply revert")
    await rig.until("the apply request", () => rig.frame().includes("Applying revert") && rig.posts(applyPath) === 1)
    await rig.evidence("mouse-40-light-1-applying")
    // The release went to the action, not to the card underneath, whose release asks to confirm Redo.
    expect(rig.frame()).not.toContain("Confirm Redo")

    // While it runs, neither the command, the card, the composer nor the palette starts another.
    rig.api.keymap.dispatchCommand("session.revert.apply")
    await rig.click("Applying revert")
    await rig.press(ENTER)
    await rig.palette("apply revert", false)
    await rig.closePalette()
    expect(rig.frame()).not.toContain("Confirm Redo")
    expect(rig.posts(applyPath)).toBe(1)

    failed.resolve(json({ message: "apply exploded" }, { status: 500 }))
    await rig.until("the retry offer", () => rig.frame().includes("Retry apply revert"))
    // At 40 columns the hint wraps word by word beside the action.
    expect(cardText(rig.frame())).toContain("Retry apply revert the last apply failed")
    expect(rig.frame()).toContain("apply exploded")
    await rig.evidence("mouse-40-light-2-failed")

    const retried = rig.gate(applyPath)
    await rig.click("Retry apply revert")
    await rig.until("the retried apply request", () => rig.posts(applyPath) === 2)
    retried.resolve(json(session))
    await rig.until("the retry to settle", () => !rig.frame().includes("Applying revert"))
    await rig.applied()
    await rig.evidence("mouse-40-light-3-applied")
    expect(rig.messageIDs()).toEqual(["msg_0001", "msg_0002"])
    expect(rig.draft()).toEqual(draft)
  })
  expect([rig.posts(applyPath), rig.posts(unrevertPath)]).toEqual([2, 0])
})

test("Apply revert is unavailable while the session is busy and once nothing is reverted", async () => {
  const rig = await withApp({ width: 80, reverted: true }, async (rig: Rig) => {
    await rig.ready("1 message reverted")
    rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
    await rig.until("the busy hint", () => rig.frame().includes("available once the session is idle"))
    await rig.evidence("busy-80-dark-busy")
    await rig.click("Apply revert")
    rig.api.keymap.dispatchCommand("session.revert.apply")
    // The palette opens after the click and the command were handled, so its frame shows their effect.
    await rig.palette("apply revert", false)
    expect(rig.frame()).not.toContain("Applying revert")
    await rig.closePalette()

    rig.emit({ id: "evt_idle", type: "session.status", properties: { sessionID, status: { type: "idle" } } })
    await rig.until("the idle hint", () => rig.frame().includes("remove the reverted messages for good"))
    // A redo elsewhere cleared the revert: the card goes, and the command with it.
    rig.updated(undefined)
    await rig.until("the card to clear", () => !rig.frame().includes("message reverted"))
    rig.api.keymap.dispatchCommand("session.revert.apply")
    await rig.palette("apply revert", false)
    await rig.closePalette()
  })
  expect(rig.posts(applyPath)).toBe(0)
})

const undone = { ...session, revert: { messageID: "msg_0003" } }

// Once the apply went through, the undone prompt in the composer is the only copy left of it. Until the events arrive,
// the card is still there to redo, and the server answers that redo as if it had restored something.
test.each([
  { redo: "during", answer: "confirmed", apply: () => json(session), left: "second question" },
  { redo: "after", answer: "confirmed", apply: () => json(session), left: "second question" },
  { redo: "during", answer: "failed", apply: () => json({ message: "apply exploded" }, { status: 500 }), left: "" },
  { redo: "during", answer: "still reverted", apply: () => json(undone), left: "" },
  { redo: "during", answer: "for another session", apply: () => json({ ...session, id: forkID }), left: "" },
])("Redo pressed $redo an apply whose answer is $answer leaves $left in the composer", async ({ redo, apply, left }) => {
  await withApp({ width: 100 }, async (rig: Rig) => {
    await rig.ready("second answer")
    const reverted = rig.gate(revertPath)
    await rig.press("\x18u")
    await rig.until("the undo request", () => rig.posts(revertPath) === 1)
    rig.updated(undone.revert)
    reverted.resolve(json(undone))
    await rig.until("the undone prompt", () => rig.draft().input === "second question")

    const applied = rig.gate(applyPath)
    rig.api.keymap.dispatchCommand("session.revert.apply")
    await rig.until("the apply request", () => rig.posts(applyPath) === 1)
    const restored = rig.gate(unrevertPath)
    if (redo === "during") await rig.press("\x18r")
    expect(rig.posts(unrevertPath)).toBe(0)
    applied.resolve(apply())
    if (redo === "after") {
      await rig.until("the apply to settle", () => !rig.frame().includes("Applying revert"))
      expect(rig.frame()).toContain("1 message reverted")
      await rig.press("\x18r")
    }
    await rig.until("the redo request", () => rig.posts(unrevertPath) === 1)

    // An undo waits for the redo before it, so its request says that the redo's answer was taken in.
    const next = rig.gate(revertPath)
    await rig.press("\x18u")
    expect(rig.posts(revertPath)).toBe(1)
    restored.resolve(json(session))
    await rig.until("the undo behind the redo", () => rig.posts(revertPath) === 2)
    expect(rig.draft().input).toBe(left)
    next.resolve(json({ message: "engine refused" }, { status: 409 }))
    await rig.until("its refusal", () => rig.frame().includes("engine refused"))
  })
})

test("the card says how many messages below it the model has not read yet", async () => {
  await withApp({ width: 80, reverted: true }, async (rig: Rig) => {
    await rig.ready("1 message reverted")
    expect(rig.frame()).not.toContain("not read by the model yet")
    const store = (id: string, text: string, ignored = false) => {
      const time = { created: session.time.created + 10 + Number(id.at(-1)) }
      const info = { id, sessionID, role: "user" as const, agent: "build", model: { providerID: "test", modelID: "model" }, time }
      const part = { id: `prt_${id}`, sessionID, messageID: id, type: "text" as const, text, ignored }
      rig.emit({ id: `evt_${id}`, type: "message.updated", properties: { sessionID, info } })
      rig.emit({ id: `evt_part_${id}`, type: "message.part.updated", properties: { sessionID, part, time: time.created } })
    }
    store("msg_0005", "a command has ended")
    rig.updated({ messageID: "msg_0003", kept: ["msg_0005"] })
    await rig.until("one message", () => cardText(rig.frame()).includes("1 message below, not read by the model yet"))
    // The model never sees a notice such as that of /pause.
    store("msg_0006", "Paused in the TUI", true)
    store("msg_0007", "a subagent has reported")
    rig.updated({ messageID: "msg_0003", kept: ["msg_0005", "msg_0006", "msg_0007"] })
    await rig.until("two messages", () => cardText(rig.frame()).includes("2 messages below, not read by the model yet"))
    expect(cardText(rig.frame())).toContain("1 message reverted")
    // Its ID stays in `kept`.
    rig.emit({ id: "evt_removed", type: "message.removed", properties: { sessionID, messageID: "msg_0007" } })
    await rig.until("the other one", () => cardText(rig.frame()).includes("1 message below, not read by the model yet"))
  })
})

for (const width of [80, 40])
  for (const mode of ["dark", "light"] as const)
    test(`the card keeps its hint whole at ${width} columns in the ${mode} theme`, async () => {
      await withApp({ width, reverted: true, mode }, async (rig: Rig) => {
        await rig.ready("1 message reverted")
        expect(rig.api.theme.mode()).toBe(mode)
        expect(cardText(rig.frame())).toContain("Apply revert remove the reverted messages for good")
        await rig.evidence(`card-${width}-${mode}`)
      })
    })

test("Enter right after /undo does not send the undone prompt again until another key is pressed", async () => {
  await withApp({ width: 100, turns: true }, async (rig: Rig) => {
    await rig.ready("second answer")
    await rig.press("/undo")
    await rig.until("the command menu", () => rig.frame().includes("Undo previous message"))
    rig.gate(revertPath).resolve(json({ ...session, revert: { messageID: "msg_0003" } }))
    await rig.press(ENTER + ENTER)
    await rig.until("the undone prompt in the composer", () => rig.draft().input === "second question")
    await rig.press(ENTER)
    await rig.until("the reason nothing was sent", () => rig.frame().includes("Not sent: undo put this prompt back"))
    expect(rig.draft().input).toBe("second question")
    expect(rig.posts(promptPath)).toBe(0)

    // Ctrl+E at the end of the text changes nothing, and is a key all the same.
    await rig.press("\x05")
    await rig.press(ENTER)
    await rig.until("the prompt to be sent", () => rig.posts(promptPath) === 1)
  })
})
