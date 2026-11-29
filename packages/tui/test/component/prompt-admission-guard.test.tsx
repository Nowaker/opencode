import { expect, setDefaultTimeout, test } from "bun:test"
import type {
  TuiComposerAdmissionGuard,
  TuiComposerAdmissionRelease,
  TuiComposerAdmissionRequest,
  TuiComposerAdmissionVerdict,
  TuiComposerTypingSubmit,
  TuiPluginApi,
} from "@opencode-ai/plugin/tui"
import { wait, withPrompt } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

type Verdict = (request: TuiComposerAdmissionRequest) => TuiComposerAdmissionVerdict

function guard(api: TuiPluginApi, answers: { check?: Verdict; claim?: Verdict } = {}) {
  const checks: TuiComposerAdmissionRequest[] = []
  const claims: TuiComposerAdmissionRequest[] = []
  const releases: TuiComposerAdmissionRelease[] = []
  const intents: TuiComposerTypingSubmit[] = []
  if (!api.prompt.registerAdmissionGuard || !api.prompt.observeTyping) throw new Error("Admission guard unavailable")
  const unobserve = api.prompt.observeTyping({ event() {}, async beforeSubmit(event) { intents.push(event) } })
  const unregister = api.prompt.registerAdmissionGuard({
    check(request) { checks.push(request); return answers.check?.(request) ?? { status: "allow" } },
    claim(request) { claims.push(request); return answers.claim?.(request) ?? { status: "allow" } },
    release(event) { releases.push(event) },
  })
  return { checks, claims, releases, intents, dispose() { unregister(); unobserve() } }
}

function recordSends(sent: Record<string, unknown>[], status = 200) {
  return async (url: URL, request: Request) => {
    if (request.method === "POST" && url.pathname.endsWith("/message")) {
      sent.push(await request.json())
      return status === 200 ? json({}) : json({ name: "BadRequest", data: { message: "refused" } }, { status })
    }
  }
}

async function type(rig: { press(bytes: string): Promise<void> }, text: string) {
  for (const char of text) await rig.press(char)
}

test("a duplicate opens a dialog on Cancel; Enter cancels with nothing recorded or sent", async () => {
  const sent: Record<string, unknown>[] = []
  await withPrompt(async (rig) => {
    const seen = guard(rig.api, { check: () => ({ status: "duplicate", detail: "Sent 2 minutes ago" }) })
    await type(rig, "hello")
    const draftID = rig.api.prompt.read().draftID
    await rig.press("\r")
    await wait(() => rig.frame().includes("Send this prompt again?"))
    expect(rig.frame()).toContain("Sent 2 minutes ago")
    expect(seen.checks).toHaveLength(1)
    expect(seen.checks[0]).toMatchObject({ sessionID: "ses_prompt_app", draftID, allowDuplicate: false, parts: [{ type: "text", text: "hello" }] })
    expect(Object.isFrozen(seen.checks[0])).toBe(true)
    expect(Object.isFrozen(seen.checks[0].parts)).toBe(true)
    await rig.press("\r")
    await wait(() => !rig.frame().includes("Send this prompt again?"))
    expect(rig.text()).toBe("hello")
    expect(rig.api.prompt.read().draftID).toBe(draftID)
    expect(seen.intents).toEqual([])
    expect(seen.claims).toEqual([])
    expect(sent).toEqual([])
    seen.dispose()
  }, { fetch: recordSends(sent) })
})

test("Send anyway retries once with the same message ID and allowDuplicate", async () => {
  const sent: Record<string, unknown>[] = []
  await withPrompt(async (rig) => {
    const seen = guard(rig.api, { check: (request) => (request.allowDuplicate ? { status: "allow" } : { status: "duplicate" }) })
    await type(rig, "again")
    await rig.press("\r")
    await wait(() => rig.frame().includes("Send Anyway"))
    await rig.press("\x1b[C")
    await rig.press("\r")
    await wait(() => sent.length === 1 && rig.text() === "")
    expect(seen.checks.map((request) => request.allowDuplicate)).toEqual([false, true])
    expect(seen.checks[1].messageID).toBe(seen.checks[0].messageID)
    expect(seen.claims).toHaveLength(1)
    expect(seen.claims[0]).toMatchObject({ messageID: seen.checks[0].messageID, allowDuplicate: true })
    expect(seen.intents.map((intent) => intent.messageID)).toEqual([seen.checks[0].messageID])
    expect(sent[0].messageID).toBe(seen.checks[0].messageID)
    expect(seen.releases).toEqual([])
    seen.dispose()
  }, { fetch: recordSends(sent) })
})

test("a duplicate found at claim asks once and resends without recording the intent again", async () => {
  const sent: Record<string, unknown>[] = []
  await withPrompt(async (rig) => {
    const seen = guard(rig.api, { claim: (request) => (request.allowDuplicate ? { status: "allow" } : { status: "duplicate" }) })
    await type(rig, "raced")
    await rig.press("\r")
    await wait(() => rig.frame().includes("Send this prompt again?"))
    expect(seen.intents).toHaveLength(1)
    expect(sent).toEqual([])
    expect(rig.text()).toBe("raced")
    await rig.press("\x1b[C")
    await rig.press("\r")
    await wait(() => sent.length === 1 && rig.text() === "")
    expect(seen.intents).toHaveLength(1)
    expect(seen.claims.map((request) => [request.messageID, request.allowDuplicate])).toEqual([
      [seen.intents[0].messageID, false],
      [seen.intents[0].messageID, true],
    ])
    expect(seen.checks).toHaveLength(1)
    expect(sent[0].messageID).toBe(seen.intents[0].messageID)
    seen.dispose()
  }, { fetch: recordSends(sent) })
})

test("a duplicate on the retry is refused without asking again", async () => {
  const sent: Record<string, unknown>[] = []
  await withPrompt(async (rig) => {
    const seen = guard(rig.api, { check: () => ({ status: "duplicate" }) })
    await type(rig, "stubborn")
    await rig.press("\r")
    await wait(() => rig.frame().includes("Send this prompt again?"))
    await rig.press("\x1b[C")
    await rig.press("\r")
    await wait(() => rig.frame().includes("Still a duplicate"))
    expect(rig.frame()).not.toContain("Send this prompt again?")
    expect(seen.checks).toHaveLength(2)
    expect(rig.text()).toBe("stubborn")
    expect(sent).toEqual([])
    seen.dispose()
  }, { fetch: recordSends(sent) })
})

test.each(["check", "claim"] as const)("a %s that throws or answers with a Promise sends nothing and offers no Send anyway", async (step) => {
  const sent: Record<string, unknown>[] = []
  await withPrompt(async (rig) => {
    const answers = {
      [step]: () => { throw new Error("store locked") },
    }
    const seen = guard(rig.api, answers)
    await type(rig, "x")
    await rig.press("\r")
    await wait(() => rig.frame().includes("Could not check for a duplicate"))
    expect(rig.frame()).toContain("store locked")
    expect(rig.frame()).not.toContain("Send this prompt again?")
    expect(rig.text()).toBe("x")
    expect(seen.releases).toEqual(step === "claim" ? [{ sessionID: "ses_prompt_app", messageID: seen.claims[0].messageID, reason: "not_dispatched" }] : [])
    seen.dispose()

    const promised = guard(rig.api, { [step]: () => Promise.resolve({ status: "allow" }) as unknown as TuiComposerAdmissionVerdict })
    await rig.press("\r")
    await wait(() => rig.frame().includes("gave no answer"))
    expect(rig.text()).toBe("x")
    expect(promised.releases).toEqual([])
    promised.dispose()
    expect(sent).toEqual([])
  }, { fetch: recordSends(sent) })
})

test("a server rejection found missing by ID releases the claim; a transport error does not", async () => {
  const sent: Record<string, unknown>[] = []
  let status = 400
  await withPrompt(async (rig) => {
    const seen = guard(rig.api)
    await type(rig, "rejected")
    await rig.press("\r")
    await wait(() => seen.releases.length === 1)
    expect(seen.releases[0]).toEqual({ sessionID: "ses_prompt_app", messageID: seen.claims[0].messageID, reason: "rejected" })
    await wait(() => rig.text() === "rejected")

    rig.api.keymap.dispatchCommand("prompt.clear")
    status = 502
    await type(rig, "maybe")
    await rig.press("\r")
    await wait(() => sent.length === 2 && rig.text() === "")
    await wait(() => rig.api.prompt.snapshot().ready)
    expect(seen.claims).toHaveLength(2)
    expect(seen.releases).toHaveLength(1)
    seen.dispose()
  }, { fetch: async (url, request) => recordSends(sent, status)(url, request) })
})

test("shell, server commands and plugin submits are not guarded", async () => {
  const sent: Record<string, unknown>[] = []
  await withPrompt(async (rig) => {
    const seen = guard(rig.api, { check: () => ({ status: "duplicate" }), claim: () => ({ status: "duplicate" }) })
    expect(rig.api.prompt.replace({ ...rig.api.prompt.snapshot(), correlationId: "plugin", text: "from plugin" }).status).toBe("accepted")
    expect(rig.api.prompt.submit({ ...rig.api.prompt.snapshot(), correlationId: "plugin-send" }).status).toBe("submitted")
    await wait(() => sent.length === 1 && rig.text() === "")
    await type(rig, "/work saved")
    await rig.press("\r")
    await wait(() => sent.length === 2 && rig.text() === "")
    await type(rig, "!echo saved")
    await rig.press("\r")
    await wait(() => sent.length === 3 && rig.text() === "")
    expect(seen.checks).toEqual([])
    expect(seen.claims).toEqual([])
    seen.dispose()
  }, { fetch: async (url, request) => {
    if (url.pathname === "/command") return json([{ name: "work", description: "Work", template: "saved" }])
    if (request.method === "POST" && url.pathname.startsWith("/session/ses_prompt_app/")) { sent.push(await request.json()); return json({}) }
  } })
})

test("a first prompt's Send anyway reuses the session it created", async () => {
  const sent: Record<string, unknown>[] = []
  let created = 0
  await withPrompt(async (rig) => {
    const seen = guard(rig.api, { check: (request) => (request.allowDuplicate ? { status: "allow" } : { status: "duplicate" }) })
    await type(rig, "first")
    await rig.press("\r")
    await wait(() => rig.frame().includes("Send this prompt again?"))
    expect(created).toBe(1)
    await rig.press("\x1b[C")
    await rig.press("\r")
    await wait(() => sent.length === 1)
    expect(created).toBe(1)
    expect(seen.checks.map((request) => request.sessionID)).toEqual(["ses_prompt_app", "ses_prompt_app"])
    expect(sent[0].messageID).toBe(seen.checks[0].messageID)
    seen.dispose()
  }, { home: true, fetch: async (url, request) => {
    if (request.method !== "POST") return
    if (url.pathname === "/session") { created++; return json({ id: "ses_prompt_app" }) }
    if (url.pathname.endsWith("/message")) { sent.push(await request.json()); return json({}) }
  } })
})

test("a disposer removes only its own guard", async () => {
  const sent: Record<string, unknown>[] = []
  await withPrompt(async (rig) => {
    const first = guard(rig.api)
    const checked: string[] = []
    const second: TuiComposerAdmissionGuard = {
      check: (request) => { checked.push(request.messageID); return { status: "allow" } },
      claim: () => ({ status: "allow" }),
      release() {},
    }
    const unregisterSecond = rig.api.prompt.registerAdmissionGuard!(second)
    first.dispose()
    await type(rig, "kept")
    await rig.press("\r")
    await wait(() => sent.length === 1 && rig.text() === "")
    expect(first.checks).toEqual([])
    expect(checked).toHaveLength(1)
    unregisterSecond()
    await type(rig, "free")
    await rig.press("\r")
    await wait(() => sent.length === 2)
    expect(checked).toHaveLength(1)
  }, { fetch: recordSends(sent) })
})
