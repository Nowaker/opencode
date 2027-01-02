import { describe, expect, test } from "bun:test"
import type { Part, Session } from "@opencode-ai/sdk/v2"
import { createStore } from "solid-js/store"
import { messagePrompt, promptTitle, revertChoices, revertSession, unrevertSession } from "../../../src/routes/session/revert"
import { resolve, revertFiles } from "../../../src/config"
import { delivered, partsOf } from "../../fixture/user-messages"

const sessionID = "ses_test"

function session(revert?: Session["revert"]): Session {
  return {
    id: sessionID,
    slug: "test",
    projectID: "project",
    directory: "/tmp",
    title: "test",
    version: "1",
    time: { created: 0, updated: 0 },
    revert,
  }
}

function harness(revert?: Session["revert"]) {
  const [store, setStore] = createStore({ session: [session(revert)] })
  const toasts: { variant: string; message: string }[] = []
  const calls: Record<string, unknown>[] = []
  const answer = {
    result: { data: {} } as { data?: unknown; error?: unknown },
    later: undefined as Promise<{ error: unknown }> | undefined,
  }
  const respond = (name: string) => (input: Record<string, unknown>) => {
    calls.push({ name, ...input })
    return answer.later ?? Promise.resolve(answer.result)
  }
  const sdk = { client: { session: { revert: respond("revert"), unrevert: respond("unrevert") } } }
  const toast = { show: (input: { variant: string; message: string }) => toasts.push(input) }
  return {
    store,
    toasts,
    calls,
    answer,
    deps: { sync: { data: store, set: setStore }, sdk, toast } as unknown as Parameters<typeof revertSession>[0],
  }
}

describe("revert choices", () => {
  test("put the configured default first", () => {
    expect(revertChoices(true).map((choice) => choice.files)).toEqual([true, false])
    expect(revertChoices(false).map((choice) => choice.files)).toEqual([false, true])
    expect(revertChoices(false).map((choice) => choice.title)).toEqual([
      "Revert messages",
      "Revert messages and files",
    ])
  })

  test("default to keeping files, unless tui.json says otherwise", () => {
    expect(revertFiles(undefined)).toBe(false)
    expect(revertFiles({ files: true })).toBe(true)
    expect(resolve({ revert: { files: true } }, { terminalSuspend: true }).revert).toEqual({ files: true })
  })

  test("the undo variants take their own keybinds", () => {
    const config = resolve(
      { keybinds: { messages_undo_keep_files: "ctrl+o", messages_undo_with_files: "ctrl+k" } },
      { terminalSuspend: true },
    )
    expect(config.keybinds.get("session.undo.messages")).toMatchObject([{ key: "ctrl+o" }])
    expect(config.keybinds.get("session.undo.files")).toMatchObject([{ key: "ctrl+k" }])
    expect(config.keybinds.get("session.undo")).toMatchObject([{ key: "<leader>u" }])
  })
})

describe("messagePrompt", () => {
  test("keeps what the user wrote and the files, not synthetic text", () => {
    const parts = [
      { id: "prt_1", sessionID, messageID: "msg_1", type: "text", text: "hello " },
      { id: "prt_2", sessionID, messageID: "msg_1", type: "text", text: "plugin note", synthetic: true },
      { id: "prt_3", sessionID, messageID: "msg_1", type: "text", text: "world" },
      { id: "prt_4", sessionID, messageID: "msg_1", type: "file", mime: "text/plain", url: "file:///a.txt" },
    ] as Part[]
    const prompt = messagePrompt(parts)
    expect(prompt.input).toBe("hello world [File 1] ")
    expect(prompt.parts).toMatchObject([{ type: "file", mime: "text/plain", url: "file:///a.txt" }])
  })

  test("gives a file sent without a placeholder one, as the composer drops a file that has none", () => {
    const part = (id: string, value: object) => ({ id, sessionID, messageID: "msg_1", type: "file", ...value }) as Part
    const image = { mime: "image/png", url: "data:image/png;base64,AA==" }
    const own = { type: "file", path: "a.png", text: { start: 0, end: 9, value: "[Image 1]" } }
    const typed = { id: "prt_1", sessionID, messageID: "msg_1", type: "text", text: "[Image 1] 看" } as Part
    const pdf = part("prt_4", { mime: "application/pdf", url: "data:application/pdf;base64,AA==", filename: "b.pdf" })

    const prompt = messagePrompt([typed, part("prt_2", { ...image, source: own }), part("prt_3", image), pdf])
    expect(prompt.input).toBe("[Image 1] 看 [Image 2] [PDF 1] ")
    expect(prompt.parts.map((item) => (item.type === "file" ? item.source : undefined))).toEqual([
      own,
      // Offsets are display cells, and the wide character takes two.
      { type: "file", path: "", text: { start: 13, end: 22, value: "[Image 2]" } },
      { type: "file", path: "b.pdf", text: { start: 23, end: 30, value: "[PDF 1]" } },
    ] as never)
    expect(messagePrompt([part("prt_5", image)]).input).toBe("[Image 1] ")
  })

  test("puts each file on its label in the text that was sent, wherever its stored position points", () => {
    const text = (value: string) => ({ id: "prt_1", sessionID, messageID: "msg_1", type: "text", text: value }) as Part
    const file = (value: string, start: number) => ({
      id: `prt_${start}`, sessionID, messageID: "msg_1", type: "file", mime: "image/png", url: "data:image/png;base64,AA==",
      source: { type: "file", path: "a.png", text: { start, end: start + value.length, value } },
    }) as Part
    const spans = (parts: Part[]) => messagePrompt(parts).parts.map((item) => item.type === "file" && item.source?.text)

    // A pasted text was expanded on submit, which moved the label after the position was stored.
    expect(spans([text("看 three pasted lines [Image 1] end"), file("[Image 1]", 4)])).toEqual([{ start: 22, end: 31, value: "[Image 1]" }])
    // A stored position that is right decides between two places with the same text.
    expect(spans([text("not @a.tsx but @a.ts"), file("@a.ts", 15)])).toEqual([{ start: 15, end: 20, value: "@a.ts" }])
    // A tab before the label takes two cells, as in the composer that stored the position.
    expect(spans([text("a\tb [Image 1]"), file("[Image 1]", 5)])).toEqual([{ start: 5, end: 14, value: "[Image 1]" }])
    // An expanded paste moves a label to the right, so one typed by hand before the stored position is not it.
    expect(spans([text("not [Image 1] but pasted lines [Image 1]"), file("[Image 1]", 18)])).toEqual([
      { start: 31, end: 40, value: "[Image 1]" },
    ])
    // A paste that got shorter moves it to the left.
    expect(spans([text("x [Image 1]"), file("[Image 1]", 9)])).toEqual([{ start: 2, end: 11, value: "[Image 1]" }])
    // A mention is not part of a longer one, but a full stop may follow it.
    expect(spans([text("pasted lines @a.tsx and @a.ts."), file("@a.ts", 9)])).toEqual([{ start: 24, end: 29, value: "@a.ts" }])
    expect(spans([text("pasted lines @a.ts.bak and @a.ts"), file("@a.ts", 9)])).toEqual([{ start: 27, end: 32, value: "@a.ts" }])
    // Nor is a folder the start of a path in it, whatever the next name begins with.
    for (const path of ["[id]/page.tsx", "(group)/page.tsx", "@modal/page.tsx", "$slug.tsx", "+page.svelte"]) {
      const input = `pasted lines @app/${path} and @app/`
      expect(spans([text(input), file("@app/", 9)])).toEqual([{ start: input.length - 5, end: input.length, value: "@app/" }])
    }
    // Two files never share one label.
    const twice = [text("see [Image 1]"), file("[Image 1]", 4), file("[Image 1]", 0)]
    expect(messagePrompt(twice).input).toBe("see [Image 1] [Image 2] ")
    expect(spans(twice)).toEqual([{ start: 4, end: 13, value: "[Image 1]" }, { start: 14, end: 23, value: "[Image 2]" }])
  })
})

describe("messagePrompt with agents", () => {
  const text = (value: string) => ({ id: "prt_1", sessionID, messageID: "msg_1", type: "text", text: value }) as Part
  const agent = (name: string, start?: number) => ({
    id: `prt_${name}`, sessionID, messageID: "msg_1", type: "agent", name,
    ...(start !== undefined && { source: { value: `@${name}`, start, end: start + name.length + 1 } }),
  }) as Part

  test("keeps a mentioned agent, at its mention", () => {
    expect(messagePrompt([text("ask @explore first"), agent("explore", 4)])).toEqual({
      input: "ask @explore first", parts: [{ type: "agent", name: "explore", source: { value: "@explore", start: 4, end: 12 } }],
    })
    // A pasted text before it was expanded on submit.
    expect(messagePrompt([text("看 three lines, ask @explore"), agent("explore", 7)]).parts).toEqual([
      { type: "agent", name: "explore", source: { value: "@explore", start: 20, end: 28 } },
    ])
  })

  test("writes the mention of an agent sent without one, as the composer drops an agent that has none", () => {
    expect(messagePrompt([text("look around"), agent("explore")])).toEqual({
      input: "look around @explore ", parts: [{ type: "agent", name: "explore", source: { value: "@explore", start: 12, end: 20 } }],
    })
    expect(messagePrompt([text("ask @explore"), agent("explore")]).input).toBe("ask @explore")
  })
})

describe("messagePrompt with deliveries", () => {
  const fromSession = { call: "vibeterm_prompt_session", from_session: "ses_other" }
  const input = (...parts: Parameters<typeof partsOf>[1]) => messagePrompt(partsOf("msg_1", parts)).input

  test("takes back what was sent, without the block that says who sent it", () => {
    expect(input(delivered(fromSession, "fix the build\n\n---\n\nand the tests"))).toBe("fix the build\n\n---\n\nand the tests")
    expect(input(delivered({ call: "vibeterm_api_prompt" }, "typed in Portal"))).toBe("typed in Portal")
  })

  test("keeps the empty lines and the rule that the sent text starts with", () => {
    expect(input(delivered(fromSession, "\n\n  indented"))).toBe("\n\n  indented")
    expect(input(delivered(fromSession, "---\n\nbelow a rule"))).toBe("---\n\nbelow a rule")
  })

  test("keeps a delivery apart from the texts beside it", () => {
    expect(input(delivered(fromSession, "first"), delivered(fromSession, "second"))).toBe("first\n\nsecond")
    expect(input(delivered(fromSession, "first"), { text: "typed" })).toBe("first\n\ntyped")
    expect(input({ text: "typed" }, delivered(fromSession, "second"))).toBe("typed\n\nsecond")
    expect(input({ text: "typed " }, { text: "on" })).toBe("typed on")
  })

  test("leaves a block that a person pasted, and one on a text that was changed since", () => {
    const sent = delivered(fromSession, "fix the build")
    expect(input({ text: sent.text })).toBe(sent.text)
    expect(input({ ...sent, text: `${sent.text} now` })).toBe(`${sent.text} now`)
  })

  test("places a file by its label in what is left", () => {
    const file = { id: "prt_9", messageID: "msg_1", sessionID, type: "file", mime: "image/png", url: "data:,", source: {
      type: "file", path: "shot.png", text: { start: 90, end: 99, value: "[Image 1]" },
    } } as Part
    const prompt = messagePrompt([...partsOf("msg_1", [delivered(fromSession, "see [Image 1]")]), file])
    expect(prompt.input).toBe("see [Image 1]")
    expect(prompt.parts.map((part) => part.type === "file" && part.source?.text)).toEqual([{ start: 4, end: 13, value: "[Image 1]" }])
  })
})

describe("promptTitle", () => {
  const text = (value: string) => ({ id: "prt_1", sessionID, messageID: "msg_1", type: "text", text: value }) as Part
  const image = (filename: string | undefined, label?: string) => ({
    id: `prt_${filename}`, sessionID, messageID: "msg_1", type: "file", mime: "image/png", filename, url: "data:image/png;base64,AA==",
    ...(label && { source: { type: "file", path: "", text: { start: 0, end: label.length, value: label } } }),
  }) as Part

  test("names the files of a prompt that holds nothing else", () => {
    expect(promptTitle([image("shot.png"), image("plan.png")])).toBe("shot.png, plan.png")
    expect(promptTitle([text("[Image 1] "), image("shot.png", "[Image 1]")])).toBe("shot.png")
    // A picture pasted from the clipboard has no name of its own.
    expect(promptTitle([text("[Image 1] "), image("clipboard", "[Image 1]")])).toBe("[Image 1]")
    expect(promptTitle([image(undefined)])).toBe("[Image 1]")
  })

  test("keeps what was typed, on one line", () => {
    expect(promptTitle([text("look at\n[Image 1]"), image("shot.png", "[Image 1]")])).toBe("look at [Image 1]")
  })
})

describe("revertSession", () => {
  test("shows the revert before the server answers and passes the files choice", async () => {
    const rig = harness()
    const pending = revertSession({ ...rig.deps, sessionID, messageID: "msg_2", files: false })
    expect(rig.store.session[0].revert).toEqual({ messageID: "msg_2" })
    expect(await pending).toBe(true)
    expect(rig.calls).toEqual([{ name: "revert", sessionID, messageID: "msg_2", files: false }])
    expect(rig.toasts).toEqual([])
  })

  test("puts the previous revert back and says why when the server refuses", async () => {
    const rig = harness({ messageID: "msg_5" })
    rig.answer.result = { error: { message: "Session is busy: ses_test" } }
    expect(await revertSession({ ...rig.deps, sessionID, messageID: "msg_2", files: true })).toBe(false)
    expect(rig.store.session[0].revert).toEqual({ messageID: "msg_5" })
    expect(rig.toasts).toEqual([{ variant: "error", message: "Session is busy: ses_test" }])
  })

  test("taking back a message stored since the undo leaves the undo where it is", async () => {
    const rig = harness({ messageID: "msg_2", kept: ["msg_5", "msg_6", "msg_7"] })
    const pending = revertSession({ ...rig.deps, sessionID, messageID: "msg_6", files: false })
    expect(rig.store.session[0].revert).toEqual({ messageID: "msg_2", kept: ["msg_5"] })
    expect(await pending).toBe(true)

    rig.answer.result = { error: { message: "boom" } }
    expect(await revertSession({ ...rig.deps, sessionID, messageID: "msg_5", files: false })).toBe(false)
    expect(rig.store.session[0].revert).toEqual({ messageID: "msg_2", kept: ["msg_5"] })
  })

  test("leaves a newer state alone when it rolls back", async () => {
    const rig = harness()
    let fail: (value: { error: unknown }) => void = () => {}
    rig.answer.later = new Promise((resolve) => (fail = resolve))
    const pending = revertSession({ ...rig.deps, sessionID, messageID: "msg_2", files: true })
    rig.deps.sync.set("session", 0, "revert", { messageID: "msg_9" })
    fail({ error: { message: "boom" } })
    await pending
    expect(rig.store.session[0].revert).toEqual({ messageID: "msg_9" })
  })

  test("unrevert clears the revert at once and restores it on failure", async () => {
    const rig = harness({ messageID: "msg_2" })
    const pending = unrevertSession({ ...rig.deps, sessionID })
    expect(rig.store.session[0].revert).toBeUndefined()
    expect(await pending).toBe(true)

    rig.answer.result = { error: new Error("offline") }
    expect(await unrevertSession({ ...rig.deps, sessionID })).toBe(false)
    expect(rig.toasts.at(-1)).toEqual({ variant: "error", message: "offline" })
  })
})
