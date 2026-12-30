import { expect, setDefaultTimeout, spyOn, test } from "bun:test"
import type { Message, Part } from "@opencode-ai/sdk/v2"
import { json } from "../../fixture/tui-sdk"
import { forkID, revertPath, session, sessionID, summarizePath, unrevertPath, withApp } from "../../fixture/apply-revert"
import { InstantPrompt } from "../../../src/instant"
import { TuiLayout } from "../../../src/layout"
import { compactSides } from "../../../src/routes/session/compact-cut"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

test("a prompt opens Message Actions from its button only, and compacts at that prompt", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.click("second question")
    await rig.actions("second question")
    const menu = rig.frame()
    for (const action of [
      "Revert messages",
      "Revert messages and files",
      "Compact before this message",
      "Compact after this message",
      "Copy",
      "Fork",
    ])
      expect(menu).toContain(action)

    const compacted = rig.gate(summarizePath)
    await rig.click("Compact before this message")
    await rig.until("the compaction request", () => rig.posts(summarizePath) === 1)
    expect(rig.bodies(summarizePath)).toEqual([
      { providerID: "test", modelID: "model", cut: { messageID: "msg_0003", side: "before" } },
    ])
    compacted.resolve(json(true))
    await rig.until("the menu to close", () => !rig.frame().includes("Message Actions"))
  })
})

test("clicking a prompt's text opens nothing while the button is on", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.click("second question")
    // The button's own menu is the next thing to open, so a menu from the first click would already be on screen.
    await rig.palette("compact session", true)
    expect(rig.frame()).not.toContain("Message Actions")
    await rig.closePalette()
  })
})

test("the first message has nothing before it to compact", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.actions("first question")
    expect(rig.frame()).not.toContain("Compact before this message")
    expect(rig.frame()).toContain("Compact after this message")
    rig.api.ui.dialog.clear()
    await rig.until("the menu to close", () => !rig.frame().includes("Message Actions"))
  })
})

test("an answer reverts from itself, keeping its prompt, and leaves the composer alone", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.actions("second answer")
    const reverted = rig.gate(revertPath)
    await rig.click("Revert messages")
    await rig.until("the revert request", () => rig.posts(revertPath) === 1)
    expect(rig.bodies(revertPath)).toEqual([{ messageID: "msg_0004", files: false, exact: true }])
    rig.updated({ messageID: "msg_0004" })
    reverted.resolve(json({ ...session, revert: { messageID: "msg_0004" } }))
    await rig.until("the answer to go", () => !rig.frame().includes("second answer"))
    expect(rig.frame()).toContain("second question")
    expect(rig.frame()).toContain("1 step reverted")
    expect(rig.draft().input).toBe("")

    // Redo brings the answer back and leaves a draft typed since alone.
    rig.setDraft("my own draft")
    const restored = rig.gate(unrevertPath)
    await rig.press("\x18r")
    await rig.until("the redo request", () => rig.posts(unrevertPath) === 1)
    rig.updated(undefined)
    restored.resolve(json(session))
    await rig.until("the answer to come back", () => rig.frame().includes("second answer"))
    expect(rig.draft().input).toBe("my own draft")
  })
})

test("a refused compaction says why", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.actions("second answer")
    const refused = rig.gate(summarizePath)
    await rig.click("Compact after this message")
    refused.resolve(
      json({ _tag: "ConflictError", resource: "x", message: "this message is already summarized" }, { status: 409 }),
    )
    await rig.until("the reason", () => rig.frame().includes("already summarized"))
  })
})

test("a server that cannot stop at a chosen message is asked for neither a compaction nor a step revert", async () => {
  await withApp({ width: 100, withoutMessageCut: true }, async (rig) => {
    await rig.ready("second answer")
    for (const action of ["Compact before this message", "Revert messages"]) {
      await rig.actions("second answer")
      await rig.click(action)
      await rig.until("the reason", () => rig.frame().includes("cannot stop at a chosen message"))
      await rig.until("the answer to stay", () => rig.frame().includes("second answer"))
      rig.api.ui.toast({ variant: "info", message: "seen" })
      await rig.until("the reason to go", () => !rig.frame().includes("cannot stop at a chosen message"))
    }
    expect(rig.posts(summarizePath)).toBe(0)
    expect(rig.posts(revertPath)).toBe(0)
  })
})

test("message_actions.prompt_button false opens the menu by clicking the prompt, and answers keep their button", async () => {
  await withApp({ width: 100, config: { message_actions: { prompt_button: false } } }, async (rig) => {
    await rig.ready("second answer")
    const lines = rig.frame().split("\n")
    const prompt = lines.findIndex((line) => line.includes("second question"))
    const answer = lines.findIndex((line) => line.includes("second answer"))
    expect(lines.slice(prompt, answer).join("\n")).not.toContain("[ actions ]")
    expect(lines.slice(answer).join("\n")).toContain("[ actions ]")
    await rig.click("second question")
    await rig.until("the message menu", () => rig.frame().includes("Message Actions"))
  })
})

test("a note stays sendable after a shell command, and not after a step that read it", async () => {
  const history = (step: boolean) => (_url: URL, messages: readonly { info: object; parts: object[] }[]) => {
    const at = (id: string) => messages.find((message) => "id" in message.info && message.info.id === id)!
    const time = { created: 1_700_000_000_010, completed: 1_700_000_000_011 }
    const part = (messageID: string, id: string) => ({ sessionID: session.id, messageID, id })
    return json([
      ...messages,
      {
        info: { ...at("msg_0003").info, id: "msg_0005", noReply: true, time },
        parts: [{ ...part("msg_0005", "prt_0005"), type: "text", text: "the waiting note" }],
      },
      {
        info: { ...at("msg_0003").info, id: "msg_0006", time },
        parts: [{ ...part("msg_0006", "prt_0006"), type: "text", text: "ran", synthetic: true, metadata: { shell_command: true } }],
      },
      {
        info: { ...at("msg_0004").info, id: "msg_0007", parentID: "msg_0006", time },
        parts: [
          ...(step ? [{ ...part("msg_0007", "prt_0007"), type: "step-start" }] : []),
          {
            ...part("msg_0007", "prt_0008"),
            type: "tool",
            tool: "bash",
            callID: "call_1",
            state: { status: "completed", input: { command: "ls" }, output: "files", title: "", metadata: {}, time: { start: 1, end: 2 } },
          },
        ],
      },
    ])
  }
  for (const step of [false, true])
    await withApp({ width: 100, history: history(step) }, async (rig) => {
      await rig.ready("the waiting note")
      await rig.actions("the waiting note")
      expect(rig.frame().includes("Send now")).toBe(!step)
    })
})

test("a compaction summary has no actions of its own", async () => {
  const history = (_url: URL, messages: readonly { info: object; parts: object[] }[]) => {
    const at = (id: string) => messages.find((message) => "id" in message.info && message.info.id === id)!
    const time = { created: 1_700_000_000_010, completed: 1_700_000_000_011 }
    const part = { sessionID: session.id }
    return json([
      ...messages,
      {
        info: { ...at("msg_0003").info, id: "msg_0005", time },
        parts: [{ ...part, id: "prt_0005", messageID: "msg_0005", type: "compaction", auto: false }],
      },
      {
        info: { ...at("msg_0004").info, id: "msg_0006", parentID: "msg_0005", summary: true, agent: "compaction", time },
        parts: [{ ...part, id: "prt_0006", messageID: "msg_0006", type: "text", text: "the summary text" }],
      },
    ])
  }
  await withApp({ width: 100, history }, async (rig) => {
    await rig.ready("the summary text")
    const lines = rig.frame().split("\n")
    const summary = lines.findIndex((line) => line.includes("the summary text"))
    expect(lines.slice(0, summary).join("\n")).toContain("[ actions ]")
    expect(lines.slice(summary).join("\n")).not.toContain("[ actions ]")
  })
})

test("compactSides offers only what is still in the conversation", () => {
  const user = (id: string) => ({ id, role: "user" }) as Message
  const assistant = (id: string, parentID: string, extra = {}) =>
    ({ id, role: "assistant", parentID, finish: "stop", ...extra }) as Message
  const request = (tail_start_id?: string) => [{ type: "compaction", auto: true, tail_start_id }] as Part[]
  const messages = [
    user("m1"),
    assistant("m2", "m1"),
    user("m3"),
    assistant("m4", "m3"),
    user("c1"),
    assistant("s1", "c1", { summary: true }),
    user("c2"),
    assistant("s2", "c2", { summary: true, finish: "error", error: { name: "ContextOverflowError" } }),
    user("m5"),
  ]
  const sides = (id: string) => compactSides(messages, { c1: request("m3"), c2: request() }, id)
  // Summarized by the last compaction that worked.
  expect(sides("m2")).toEqual({ before: false, after: false })
  // The oldest message that compaction kept.
  expect(sides("m3")).toEqual({ before: false, after: true })
  expect(sides("m4")).toEqual({ before: true, after: true })
  expect(sides("m5")).toEqual({ before: true, after: true })
  // Compactions are not messages to cut at.
  for (const id of ["c1", "s1", "c2", "s2"]) expect(sides(id)).toEqual({ before: false, after: false })
})

test("text kept from the startup screen leaves a forked prompt and its attachment alone, and goes to the next empty prompt", async () => {
  const text = "typed for a subagent"
  const kept = [{ screen: true, text, caret: text.length, placeholder: 0, revision: 1, homeBottomRows: 3, expired: { sessionID: "ses_child" } }]
  const state = { expired: false }
  const claim = spyOn(InstantPrompt, "claim").mockImplementation((target) =>
    state.expired && target && !target.occupied ? kept.shift() : undefined,
  )
  try {
    await withApp({ width: 100 }, async (rig) => {
      await rig.ready("second answer")
      const file: Part = { id: "prt_0003_file", sessionID, messageID: "msg_0003", type: "file", mime: "text/plain", filename: "notes.txt", url: "file:///notes.txt" }
      rig.emit({ id: "evt_file", type: "message.part.updated", properties: { sessionID, part: file, time: 1 } })
      await rig.until("the attachment", () => rig.frame().includes("notes.txt"))
      state.expired = true
      const forked = rig.gate(`/session/${sessionID}/fork`)
      await rig.actions("second question")
      await rig.click("Fork")
      forked.resolve(json({ ...session, id: forkID }))
      await rig.until("the forked prompt", () => rig.api.prompt.snapshot().sessionID === forkID && rig.api.prompt.snapshot().ready)
      expect(rig.draft().input).toBe("second question [File 1] ")
      expect(rig.api.prompt.snapshot().parts).toBe(1)
      expect(rig.frame()).not.toContain(TuiLayout.StartupNotice.elsewhere)
      rig.setDraft("")
      rig.api.route.navigate("home")
      await rig.until("the kept text at home", () => rig.frame().includes(TuiLayout.StartupNotice.elsewhere))
      expect(rig.draft().input).toBe(text)
    })
  } finally {
    claim.mockRestore()
  }
})

test("text already shown again survives a forked prompt that is left with its text in the box", async () => {
  const text = "typed for a subagent"
  const claims = [{ screen: true, text, caret: text.length, placeholder: 0, queued: {}, revision: 1, homeBottomRows: 3, expired: { sessionID: "ses_child" } }]
  const claim = spyOn(InstantPrompt, "claim").mockImplementation((target) => (target ? claims.shift() : undefined))
  try {
    await withApp({ width: 100 }, async (rig) => {
      await rig.ready("second answer")
      await rig.until("the kept text", () => rig.draft().input === text)
      const forked = rig.gate(`/session/${sessionID}/fork`)
      await rig.actions("second question")
      await rig.click("Fork")
      forked.resolve(json({ ...session, id: forkID }))
      await rig.until("the forked prompt", () => rig.api.prompt.snapshot().sessionID === forkID && rig.api.prompt.snapshot().ready)
      expect(rig.draft().input).toBe("second question")
      rig.api.route.navigate("home")
      await rig.until("the forked text at home", () => rig.api.prompt.snapshot().sessionID === null && rig.draft().input === "second question")
      rig.setDraft("")
      rig.api.route.navigate("session", { sessionID: forkID })
      await rig.until("the kept text in the next empty prompt", () => rig.draft().input === text)
      await rig.until("where it is from", () => rig.frame().includes(TuiLayout.StartupNotice.elsewhere))
    })
  } finally {
    claim.mockRestore()
  }
})

test("Enter right after Revert messages does not send the reverted prompt again", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    const reverted = rig.gate(revertPath)
    await rig.actions("second question")
    await rig.click("Revert messages")
    reverted.resolve(json({ ...session, revert: { messageID: "msg_0003" } }))
    await rig.until("the reverted prompt in the composer", () => rig.draft().input === "second question")
    await rig.press("\r")
    await rig.until("the reason nothing was sent", () => rig.frame().includes("Not sent: undo put this prompt back"))
    expect(rig.posts(`/session/${sessionID}/message`)).toBe(0)
  })
})
