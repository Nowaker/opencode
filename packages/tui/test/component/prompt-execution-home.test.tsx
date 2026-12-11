import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiComposerExecutionHomeRefusal, TuiComposerSnapshot } from "@opencode-ai/plugin/tui"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

const sessionID = "ses_prompt_app"
const transfer = `vt-transfer-session ${sessionID}`
// The engine's typed refusal for a session whose execution home is another machine.
const elsewhere = (home: { machine: string | null; hostname: string | null }) => ({
  code: "execution-home-elsewhere",
  sessionId: sessionID,
  machineId: "machine-m4max",
  ...home,
  message: "Refused by the execution-home guard",
})

async function type(rig: PromptRig, text: string) {
  for (const char of text) await rig.press(char)
}

const flat = (rig: PromptRig) => rig.frame().replace(/\s+/g, " ")

// Records each refusal event with what the composer held and showed at that moment.
function listen(rig: PromptRig) {
  const subscribe = rig.api.prompt.onExecutionHomeRefusal
  if (!subscribe) throw new Error("execution-home refusals are not observable")
  const events: { event: TuiComposerExecutionHomeRefusal; text: string; current: TuiComposerSnapshot }[] = []
  const stop = subscribe((event) =>
    events.push({ event: structuredClone(event), text: rig.text(), current: rig.api.prompt.snapshot() }),
  )
  return { events, stop }
}

function refuseSends(body: unknown, sends: Record<string, unknown>[] = [], gate?: Promise<void>) {
  return async (url: URL, request: Request) => {
    if (request.method !== "POST" || !url.pathname.startsWith(`/session/${sessionID}/`)) return
    sends.push(await request.json())
    await gate
    return json(body, { status: 409 })
  }
}

test("a typed prompt refused for a foreign home comes back whole and names the home and the transfer", async () => {
  const sends: Record<string, unknown>[] = []
  await withPrompt(
    async (rig) => {
      await type(rig, "see ")
      await rig.press("\x1b[200~one\ntwo\nthree\x1b[201~")
      await type(rig, "now")
      const draft = { text: rig.text(), parts: rig.parts(), draftID: rig.api.prompt.read().draftID }
      expect(draft.parts).toMatchObject([{ type: "text", text: "one\ntwo\nthree" }])
      // A listener that unsubscribed before the send hears nothing; the one subscribed after it hears it once.
      const stale = listen(rig)
      stale.stop()
      const seen = listen(rig)
      await rig.press("\r")
      await wait(() => flat(rig).includes(transfer))
      expect(sends).toHaveLength(1)
      expect(rig.text()).toBe(draft.text)
      expect(rig.parts()).toEqual(draft.parts)
      expect(rig.api.prompt.read().draftID).toBe(draft.draftID)
      expect(flat(rig)).toContain("execution home is m4max (nwkr-m4max)")
      expect(rig.api.prompt.read().caret?.offset).toBe(draft.text.length)

      expect(stale.events).toEqual([])
      expect(seen.events).toHaveLength(1)
      const [heard] = seen.events
      // Published after the restore: the composer already held the draft, and the snapshot is that composer.
      expect(heard.text).toBe(draft.text)
      expect(heard.event.snapshot).toEqual(heard.current)
      expect(heard.event).toMatchObject({
        refusal: elsewhere({ machine: "m4max", hostname: "nwkr-m4max" }),
        messageID: sends[0].messageID,
        kind: "prompt",
        draft: { input: draft.text, parts: draft.parts, draftID: draft.draftID, mode: "normal" },
        restored: "restored",
      })
      // The parts exactly as sent: the paste expanded, the client part ID kept.
      expect(heard.event.parts).toEqual(sends[0].parts as TuiComposerExecutionHomeRefusal["parts"])
      expect(heard.event.parts).toMatchObject([{ type: "text", id: expect.stringMatching(/^prt_/) }])
      expect(JSON.stringify(heard.event.parts)).toContain("one\\ntwo\\nthree")
      expect(JSON.stringify(heard.event.parts)).not.toContain("[Pasted")

      // A new subscription is not replayed the refusal it missed.
      seen.stop()
      const late = listen(rig)
      await rig.settle()
      expect(late.events).toEqual([])
      expect(seen.events).toHaveLength(1)
      late.stop()
    },
    { height: 30, fetch: refuseSends(elsewhere({ machine: "m4max", hostname: "nwkr-m4max" }), sends) },
  )
})

test("text typed while the refused prompt was pending stays, below the returned draft", async () => {
  const release = Promise.withResolvers<void>()
  const sends: Record<string, unknown>[] = []
  await withPrompt(
    async (rig) => {
      const seen = listen(rig)
      await type(rig, "first")
      await rig.press("\r")
      await wait(() => sends.length === 1 && rig.text() === "")
      await type(rig, "second")
      release.resolve()
      await wait(() => flat(rig).includes(transfer))
      expect(rig.text()).toBe("first\n\n--\n\nsecond")
      expect(flat(rig)).toContain("execution home is nwkr-m4max")
      expect(seen.events.map((heard) => [heard.event.restored, heard.event.draft.input, heard.text])).toEqual([
        ["merged", "first", "first\n\n--\n\nsecond"],
      ])
      seen.stop()
    },
    { height: 30, fetch: refuseSends(elsewhere({ machine: null, hostname: "nwkr-m4max" }), sends, release.promise) },
  )
})

test("a typed shell command refused for a foreign home comes back in shell mode", async () => {
  const sends: Record<string, unknown>[] = []
  await withPrompt(
    async (rig) => {
      const seen = listen(rig)
      await type(rig, "!printf saved")
      expect(rig.api.prompt.read().mode).toBe("shell")
      await rig.press("\r")
      await wait(() => flat(rig).includes(transfer))
      expect(rig.text()).toBe("printf saved")
      expect(rig.api.prompt.read().mode).toBe("shell")
      expect(flat(rig)).toContain("execution home is machine-m4max")
      expect(seen.events).toHaveLength(1)
      expect(seen.events[0].event).toMatchObject({
        kind: "shell",
        parts: [],
        messageID: sends[0].messageID,
        draft: { input: "printf saved", mode: "shell" },
        restored: "restored",
      })
      seen.stop()
    },
    { height: 30, fetch: refuseSends(elsewhere({ machine: null, hostname: null }), sends) },
  )
})

test("a typed refusal with no known home still offers the transfer, without naming a home", async () => {
  await withPrompt(
    async (rig) => {
      const seen = listen(rig)
      await type(rig, "unsure")
      await rig.press("\r")
      await wait(() => flat(rig).includes(transfer))
      expect(rig.text()).toBe("unsure")
      expect(flat(rig)).toContain("execution home could not be confirmed")
      expect(seen.events.map((heard) => heard.event.refusal)).toEqual([
        { code: "ambiguous-session-authority", sessionId: sessionID, message: "Execution home unknown" },
      ])
      seen.stop()
    },
    {
      height: 30,
      fetch: refuseSends({ code: "ambiguous-session-authority", sessionId: sessionID, message: "Execution home unknown" }),
    },
  )
})

test("a plugin submit refused for a foreign home reports the engine's refusal without the human transfer copy", async () => {
  await withPrompt(
    async (rig) => {
      const seen = listen(rig)
      expect(rig.api.prompt.replace({ ...rig.api.prompt.snapshot(), correlationId: "plugin", text: "from plugin" }).status).toBe("accepted")
      expect(rig.api.prompt.submit({ ...rig.api.prompt.snapshot(), correlationId: "plugin-send" }).status).toBe("submitted")
      await wait(() => flat(rig).includes("Refused by the execution-home guard"))
      expect(rig.text()).toBe("from plugin")
      expect(flat(rig)).not.toContain("vt-transfer-session")
      expect(flat(rig)).not.toContain("execution home is")
      expect(seen.events).toEqual([])
      seen.stop()
    },
    { height: 30, fetch: refuseSends(elsewhere({ machine: "m4max", hostname: "nwkr-m4max" })) },
  )
})

test("programmatic dispatch of the submit key command does not publish a typed refusal", async () => {
  const sends: Record<string, unknown>[] = []
  await withPrompt(
    async (rig) => {
      const seen = listen(rig)
      await type(rig, "from a dispatched command")
      expect(rig.api.keymap.dispatchCommand("prompt.submit").ok).toBe(true)
      await wait(() => flat(rig).includes("Refused by the execution-home guard"))
      expect(sends).toHaveLength(1)
      expect(rig.text()).toBe("from a dispatched command")
      expect(flat(rig)).not.toContain("vt-transfer-session")
      expect(seen.events).toEqual([])
      seen.stop()
    },
    { height: 30, fetch: refuseSends(elsewhere({ machine: "m4max", hostname: null }), sends) },
  )
})

test("a delivery refused for a foreign home is never given to the composer or shown as sent", async () => {
  const sends: Record<string, unknown>[] = []
  await withPrompt(
    async (rig) => {
      const seen = listen(rig)
      await type(rig, "mine")
      expect(rig.api.prompt.deliver({ sessionID, text: "delivered" }).status).toBe("submitted")
      await wait(() => sends.length === 1)
      await wait(() => rig.api.prompt.snapshot().busy === false)
      expect(rig.text()).toBe("mine")
      expect(flat(rig)).not.toContain("vt-transfer-session")
      expect(flat(rig)).not.toContain("delivered")
      expect(seen.events).toEqual([])
      seen.stop()
    },
    { height: 30, fetch: refuseSends(elsewhere({ machine: "m4max", hostname: "nwkr-m4max" }), sends) },
  )
})

test("a typed slash command refused for a foreign home is reported as a command, not a prompt", async () => {
  const sends: Record<string, unknown>[] = []
  const refuse = refuseSends(elsewhere({ machine: "m4max", hostname: "nwkr-m4max" }), sends)
  await withPrompt(
    async (rig) => {
      const seen = listen(rig)
      await type(rig, "/work saved")
      await rig.press("\r")
      await wait(() => flat(rig).includes(transfer))
      expect(rig.text()).toBe("/work saved")
      expect(sends).toMatchObject([{ command: "work", arguments: "saved" }])
      expect(seen.events).toHaveLength(1)
      expect(seen.events[0].event).toMatchObject({
        kind: "command",
        parts: [],
        messageID: sends[0].messageID,
        draft: { input: "/work saved", mode: "normal" },
      })
      seen.stop()
    },
    {
      height: 30,
      fetch: async (url, request) => {
        if (url.pathname === "/command") return json([{ name: "work", description: "Work", template: "saved" }])
        return refuse(url, request)
      },
    },
  )
})

test("a typed prompt with an attachment reports the attachment exactly as sent", async () => {
  const sends: Record<string, unknown>[] = []
  const label = "[Image 1]"
  const image = {
    type: "file" as const,
    mime: "image/png",
    filename: "a.png",
    url: "data:image/png;base64,AAA",
    source: { type: "file" as const, path: "a.png", text: { start: 5, end: 5 + label.length, value: label } },
  }
  await withPrompt(
    async (rig) => {
      const text = `look ${label} `
      expect(rig.api.prompt.replace({ ...rig.api.prompt.snapshot(), correlationId: "attach", text, promptParts: [image] }).status).toBe("accepted")
      await type(rig, "here")
      const parts = rig.parts()
      expect(parts).toMatchObject([{ type: "file", filename: "a.png" }])
      const seen = listen(rig)
      await rig.press("\r")
      await wait(() => flat(rig).includes(transfer))
      expect(rig.text()).toBe(`${text}here`)
      expect(rig.parts()).toEqual(parts)
      expect(seen.events).toHaveLength(1)
      const [heard] = seen.events
      expect(heard.event.parts).toEqual(sends[0].parts as TuiComposerExecutionHomeRefusal["parts"])
      expect(heard.event.parts).toMatchObject([
        { type: "text", text: `${text}here` },
        { type: "file", mime: "image/png", filename: "a.png", url: image.url },
      ])
      expect(heard.event.draft).toMatchObject({ input: `${text}here`, parts })
      seen.stop()
    },
    { height: 30, fetch: refuseSends(elsewhere({ machine: "m4max", hostname: "nwkr-m4max" }), sends) },
  )
})
