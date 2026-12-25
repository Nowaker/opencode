import { describe, expect, jest, test } from "bun:test"
import { createRoot } from "solid-js"
import { createPromptAdmission, serverAnswer, type AdmissionLookup, type AdmissionSend } from "../../src/prompt/admission"
import type { SubmitKey } from "../../src/prompt/human-submission"
import type { SessionArchive } from "@opencode-ai/schema/session-archive"

type Body = { messageID: string; textPartID: string; text: string }

const fault = (message: string) => serverAnswer({ name: "UnknownError", data: { message } }, 500)!
const refusal = (message: string) =>
  serverAnswer({ name: "PromptAdmissionError", data: { message, possiblyAccepted: false } }, 400)!

// A server that stores messages by ID the way the session projector does: a second write with the same IDs
// replaces the first one instead of adding another.
function createServer() {
  const messages = new Map<string, string[]>()
  const sends: Body[] = []
  const keys: (SubmitKey | undefined)[] = []
  const behaviors: ((body: Body) => Promise<AdmissionSend>)[] = []
  const lookups: (() => Promise<AdmissionLookup> | undefined)[] = []
  const store = (body: Body) => messages.set(body.messageID, [body.textPartID])
  return {
    messages,
    sends,
    /** The key press each send was given. */
    keys,
    /** Next send stores the message and answers ok. */
    accept: () => behaviors.push(async (body) => (store(body), { type: "ok" })),
    /** Next send stores nothing; the server answers with an error. */
    reject: (message = "database is locked", archive?: SessionArchive.Details) => behaviors.push(async () => ({ type: "rejected", message, answer: fault(message), archive })),
    /** Next send is stored, but the response is lost on the way back. */
    lose: () => behaviors.push(async (body) => (store(body), { type: "ambiguous", message: "bad gateway" })),
    /** Next send never reaches the server, and nothing comes back. */
    drop: () => behaviors.push(async () => ({ type: "ambiguous", message: "connection reset" })),
    /** Next send stores the message but not its text part, then fails. */
    partial: () =>
      behaviors.push(async (body) => (messages.set(body.messageID, []), { type: "rejected", message: "locked", answer: fault("locked") })),
    /** Next send is turned down before the server stores anything, in so many words. */
    refuse: (message: string) => behaviors.push(async () => ({ type: "rejected", message, answer: refusal(message) })),
    /** Next send stays in flight until released. */
    hold: () => {
      const gate = Promise.withResolvers<AdmissionSend>()
      behaviors.push(async (body) => {
        const result = await gate.promise
        if (result.type === "ok") store(body)
        return result
      })
      return gate
    },
    /** Next lookup fails, as if the server were unreachable. */
    unreachable: () => lookups.push(async () => ({ type: "error", message: "connection refused" })),
    store,
    io: {
      pollMs: 10,
      pollLimit: 50,
      slowMs: 5,
      async send(body: Body, key?: SubmitKey) {
        sends.push(body)
        keys.push(key)
        const next = behaviors.shift()
        if (!next) throw new Error("unexpected send")
        return next(body)
      },
      async lookup(_sessionID: string, messageID: string): Promise<AdmissionLookup> {
        const override = lookups.shift()?.()
        if (override) return override
        const parts = messages.get(messageID)
        return parts ? { type: "found", partIDs: parts } : { type: "missing" }
      },
    },
  }
}

function setup() {
  const server = createServer()
  const { admission, dispose } = createRoot((dispose) => ({ admission: createPromptAdmission(server.io), dispose }))
  let count = 0
  const submit = (text: string, delivery?: boolean, key?: SubmitKey) => {
    count += 1
    const messageID = `msg_${count}`
    const body = { messageID, textPartID: `prt_${count}`, text }
    admission.submit({
      messageID,
      sessionID: "ses_1",
      textPartID: body.textPartID,
      prompt: { input: text, parts: [], mode: "normal" },
      body,
      ...(delivery ? { delivery } : {}),
    }, key)
    return messageID
  }
  const state = (messageID: string) => admission.entries().find((entry) => entry.messageID === messageID)?.state
  return { server, admission, dispose, submit, state }
}

async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await Bun.sleep(2)
  }
  throw new Error("condition never held")
}

describe("prompt admission", () => {
  test("an accepted prompt stops being tracked", async () => {
    const t = setup()
    t.server.accept()
    const id = t.submit("hello")
    expect(t.state(id)).toBe("sending")
    await until(() => t.state(id) === undefined)
    expect(t.server.messages.size).toBe(1)
    t.dispose()
  })

  test("the message's text part arriving acknowledges it while the request is still open", async () => {
    const t = setup()
    const gate = t.server.hold()
    const id = t.submit("long turn")
    t.admission.acknowledge(id, "prt_other")
    expect(t.state(id)).toBe("sending")
    t.admission.acknowledge(id, "prt_1")
    expect(t.state(id)).toBeUndefined()
    // A failure reported after admission, e.g. the turn ending badly, is not a failed send.
    gate.resolve({ type: "ambiguous", message: "connection reset" })
    await Bun.sleep(20)
    expect(t.admission.entries()).toHaveLength(0)
    t.dispose()
  })

  test("a definite rejection hands the draft back", async () => {
    const t = setup()
    t.server.reject()
    const id = t.submit("keep me")
    await until(() => t.state(id) === "rejected")
    const entry = t.admission.entries()[0]
    expect(entry.error).toBe("database is locked")
    expect(t.admission.release(id)).toEqual({ input: "keep me", parts: [], mode: "normal" })
    expect(t.admission.entries()).toHaveLength(0)
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })

  test("an error after the message was stored is not a rejection", async () => {
    const t = setup()
    t.server.lose()
    const id = t.submit("stored anyway")
    await until(() => t.state(id) === undefined)
    expect(t.server.sends).toHaveLength(1)
    expect(t.server.messages.size).toBe(1)
    t.dispose()
  })

  // A chat.message hook can replace the text part, and then the prompt ran although its own part is nowhere.
  test("a message found without the text part it was sent with may have run, so its draft stays held", async () => {
    const t = setup()
    t.server.partial()
    const id = t.submit("half")
    await until(() => t.state(id) === "unknown")
    expect(t.admission.entries()[0]).toMatchObject({ error: "locked", stored: true })
    // It is there, so there is nothing to send again.
    await t.admission.resend(id)
    expect(t.server.sends).toHaveLength(1)
    expect(t.admission.release(id)?.input).toBe("half")
    t.dispose()
  })

  test("a refusal the server gives before it stores anything needs no lookup to be sure", async () => {
    const t = setup()
    t.server.refuse("not on a Friday")
    t.server.unreachable()
    const id = t.submit("deploy")
    await until(() => t.state(id) === "rejected")
    expect(t.admission.entries()[0].answer).toMatchObject({ refused: true, deliberate: true })
    t.dispose()
  })

  test("an ambiguous failure is reconciled by ID, and a resend reuses the ID", async () => {
    const t = setup()
    t.server.drop()
    t.server.unreachable()
    const id = t.submit("did it land?")
    await until(() => t.state(id) === "unknown")

    t.server.lose()
    await t.admission.resend(id)
    await until(() => t.state(id) === undefined)
    expect(t.server.sends.map((body) => body.messageID)).toEqual([id, id])
    expect(t.server.messages.size).toBe(1)
    t.dispose()
  })

  test("the key that submitted a prompt goes with its first send only", async () => {
    const t = setup()
    const key = { start: 0, end: 1, reading: 0 }
    t.server.drop()
    t.server.unreachable()
    const id = t.submit("did it land?", false, key)
    await until(() => t.state(id) === "unknown")
    t.server.accept()
    await t.admission.resend(id)
    expect(t.server.keys).toEqual([key, undefined])
    t.dispose()
  })

  test("a resend that finds the message already stored sends nothing", async () => {
    const t = setup()
    t.server.drop()
    t.server.unreachable()
    const id = t.submit("landed late")
    await until(() => t.state(id) === "unknown")
    t.server.store(t.server.sends[0])
    await t.admission.resend(id)
    expect(t.state(id)).toBeUndefined()
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })

  test("a resend that finds the message under another text part sends nothing", async () => {
    const t = setup()
    t.server.drop()
    t.server.unreachable()
    const id = t.submit("landed with other text")
    await until(() => t.state(id) === "unknown")
    t.server.messages.set(id, ["prt_from_a_hook"])
    await t.admission.resend(id)
    expect(t.admission.entries()[0]).toMatchObject({ state: "unknown", stored: true })
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })

  test("a resend does not send when the lookup cannot reach the server", async () => {
    const t = setup()
    t.server.drop()
    t.server.unreachable()
    const id = t.submit("offline")
    await until(() => t.state(id) === "unknown")
    t.server.unreachable()
    await t.admission.resend(id)
    expect(t.state(id)).toBe("unknown")
    expect(t.admission.entries()[0].error).toBe("connection refused")
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })

  test("an unknown prompt the server stores later is picked up by polling", async () => {
    const t = setup()
    t.server.drop()
    t.server.unreachable()
    const id = t.submit("slow write")
    await until(() => t.state(id) === "unknown")
    t.server.store(t.server.sends[0])
    await until(() => t.state(id) === undefined)
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })

  test("a slow send is marked slow, and a missed event is recovered by lookup", async () => {
    const t = setup()
    const gate = t.server.hold()
    const id = t.submit("no events")
    await until(() => t.admission.entries()[0]?.slow === true)
    t.server.store(t.server.sends[0])
    await until(() => t.state(id) === undefined)
    gate.resolve({ type: "ok" })
    t.dispose()
  })

  test.each([false, true])("a refused delivery is dropped rather than restored to the composer (archive: %s)", async (archived) => {
    const t = setup()
    t.server.reject("refused", archived ? { sessionID: "ses_1", archivedAt: 123 } : undefined)
    const id = t.submit("from another session", true)
    await until(() => t.state(id) === undefined)
    expect(t.server.messages.size).toBe(0)
    expect(t.admission.release(id)).toBeUndefined()
    t.dispose()
  })

  test("a delivery whose answer is lost is dropped too, for its sender to look up by ID", async () => {
    const t = setup()
    t.server.drop()
    const id = t.submit("from another session", true)
    await until(() => t.state(id) === undefined)
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })

  test.each([
    { outcome: "succeeds", result: { type: "ok" } as const },
    { outcome: "is lost", result: { type: "ambiguous", message: "bad gateway" } as const },
  ])("a slow send that $outcome after its readbacks ran out leaves the prompt exhausted, unread and unsent", async ({ result }) => {
    const pollMs = 100
    const slowMs = 30
    jest.useFakeTimers()
    const send = Promise.withResolvers<AdmissionSend>()
    const sends: string[] = []
    const lookups: ((found: AdmissionLookup) => void)[] = []
    const { admission, dispose } = createRoot((dispose) => ({
      dispose,
      admission: createPromptAdmission<Body>({
        pollMs,
        pollLimit: 3,
        slowMs,
        send: (body) => (sends.push(body.messageID), send.promise),
        lookup: () => new Promise<AdmissionLookup>((resolve) => lookups.push(resolve)),
      }),
    }))
    try {
      const entry = () => admission.entries()[0]
      // Promise turns only: no timer runs here, so the admission moves on only as far as the answer it was given.
      const settled = async (ready: () => boolean, turns = 100): Promise<void> => {
        if (ready()) return
        if (turns === 0) throw new Error("the admission never settled")
        await Promise.resolve()
        return settled(ready, turns - 1)
      }
      const due = (n: number) => {
        jest.advanceTimersByTime(pollMs - 1)
        expect(lookups).toHaveLength(n - 1)
        jest.advanceTimersByTime(1)
        expect(lookups).toHaveLength(n)
      }
      // Answers lookup `n`: stored, but not placed in the transcript. Resolves once the next poll is armed.
      const stored = async (n: number) => {
        const armed = jest.getTimerCount()
        lookups[n - 1]({ type: "stored" })
        await settled(() => jest.getTimerCount() > armed)
      }
      admission.submit({
        messageID: "msg_1",
        sessionID: "ses_1",
        textPartID: "prt_1",
        prompt: { input: "late answer", parts: [], mode: "normal" },
        body: { messageID: "msg_1", textPartID: "prt_1", text: "late answer" },
      })
      expect(sends).toEqual(["msg_1"])

      jest.advanceTimersByTime(slowMs - 1)
      expect(entry()?.slow).toBe(false)
      jest.advanceTimersByTime(1)
      expect(entry()?.slow).toBe(true)
      jest.advanceTimersByTime(pollMs - slowMs - 1)
      expect(lookups).toHaveLength(0)
      jest.advanceTimersByTime(1)
      expect(lookups).toHaveLength(1)
      await stored(1)
      expect(entry()?.state).toBe("confirmed")
      for (const n of [2, 3]) {
        due(n)
        await stored(n)
        expect(entry()?.state).toBe("confirmed")
      }
      due(4)
      lookups[3]({ type: "stored" })
      await settled(() => entry()?.state === "readback-exhausted")

      send.resolve(result)
      // The admission awaited this promise first, so it has handled the late answer when this await resumes.
      await send.promise
      expect(entry()?.state).toBe("readback-exhausted")
      jest.advanceTimersByTime(pollMs * 3)
      expect(lookups).toHaveLength(4)

      void admission.resend("msg_1")
      expect(admission.release("msg_1")).toBeUndefined()
      expect(admission.entries().map((item) => [item.messageID, item.state])).toEqual([["msg_1", "readback-exhausted"]])
      expect(lookups).toHaveLength(4)
      expect(sends).toEqual(["msg_1"])
    } finally {
      dispose()
      jest.useRealTimers()
    }
  })

  test("confirmed admission holds history after readback exhaustion until acknowledgement", async () => {
    jest.useFakeTimers()
    const held = new Set<string>()
    const { admission, dispose } = createRoot((dispose) => ({
      dispose,
      admission: createPromptAdmission<Body>({
        pollMs: 100,
        pollLimit: 1,
        hold(sessionID) {
          held.add(sessionID)
          return () => { held.delete(sessionID) }
        },
        send: async () => ({ type: "ok" }),
        lookup: async () => ({ type: "stored" }),
      }),
    }))
    try {
      admission.submit({ messageID: "msg_1", sessionID: "ses_1", textPartID: "prt_1", prompt: { input: "pending", parts: [] }, body: { messageID: "msg_1", textPartID: "prt_1", text: "pending" } })
      for (let n = 0; n < 20 && admission.entries()[0]?.state !== "readback-exhausted"; n++) await Promise.resolve()
      expect(admission.entries()[0]?.state).toBe("readback-exhausted")
      expect(held.has("ses_1")).toBe(true)
      admission.acknowledge("msg_1", "prt_1")
      expect(held.has("ses_1")).toBe(false)
    } finally {
      dispose()
      jest.useRealTimers()
    }
  })

  test("submitting an ID it already tracks sends nothing more", async () => {
    const t = setup()
    const gate = t.server.hold()
    const id = t.submit("once")
    t.admission.submit({ messageID: id, sessionID: "ses_1", textPartID: "prt_1", prompt: { input: "once", parts: [] }, body: { messageID: id, textPartID: "prt_1", text: "once" } })
    expect(t.admission.entries()).toHaveLength(1)
    gate.resolve({ type: "ok" })
    await until(() => t.state(id) === undefined)
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })
})

describe("serverAnswer", () => {
  test("a proxy's answer is no answer of the server, whatever its status", () => {
    for (const body of ["<html>Request Timeout</html>", {}, "", undefined, { error: "timeout" }, { message: "Request Timeout" }])
      expect(serverAnswer(body, 408)).toBeUndefined()
  })

  test("a body like the server's own counts only with the status the server sends it with", () => {
    const admission = { name: "PromptAdmissionError", data: { message: "no", possiblyAccepted: false } }
    expect(serverAnswer(admission, 400)).toBeDefined()
    expect(serverAnswer({ name: "UnknownError", data: { message: "broken" } }, 500)).toBeDefined()
    for (const status of [undefined, 200, 408, 429, 499, 502, 503, 504, 524]) {
      expect(serverAnswer(admission, status)).toBeUndefined()
      expect(serverAnswer({ name: "UnknownError", data: { message: "broken" } }, status)).toBeUndefined()
      expect(serverAnswer({ _tag: "Timeout", message: "slow" }, status)).toBeUndefined()
    }
    expect(serverAnswer({ _tag: "toString", message: "odd" }, 400)).toBeUndefined()
  })

  test("only a refusal given before anything is stored counts as one", () => {
    const refused = (body: unknown, status: number) => serverAnswer(body, status)?.refused
    expect(refused({ name: "PromptAdmissionError", data: { message: "no", possiblyAccepted: false } }, 400)).toBe(true)
    expect(refused({ _tag: "SessionBusyError", sessionID: "ses_1", message: "busy" }, 409)).toBe(true)
    expect(refused({ _tag: "InvalidRequestError", message: "bad" }, 400)).toBe(true)
    expect(refused({ code: "ambiguous-session-authority", sessionId: "ses_1", message: "elsewhere" }, 409)).toBe(true)
    expect(refused({ name: "NotFoundError", data: { message: "gone" } }, 404)).toBe(false)
    expect(refused({ _tag: "BadRequest" }, 400)).toBe(false)
    expect(refused({ name: "UnknownError", data: { message: "broken" } }, 500)).toBe(false)
  })

  test("it keeps the message, what finds the error in the log, and nothing else", () => {
    const answer = serverAnswer(
      { name: "UnknownError", data: { message: "x".repeat(100_000), ref: "err_1", stack: "at secret.ts", headers: { cookie: "c" } } },
      500,
    )
    expect(answer?.error).toEqual({
      name: "UnknownError",
      data: { message: `${"x".repeat(4_000)}… [cut at 4,000 characters]`, ref: "err_1" },
    })
  })
})

describe("a TUI that exits", () => {
  const settledWithin = (stored: Promise<void>, ms: number) =>
    Promise.race([stored.then(() => true), new Promise<boolean>((resolve) => setTimeout(resolve, ms, false))])

  test("waits for a prompt still being sent until it is stored, though its turn goes on", async () => {
    const { server, admission, dispose, submit } = setup()
    server.hold()
    const messageID = submit("hello")
    const looked = Promise.withResolvers<void>()
    const stored = admission.stored(async (entry) => {
      looked.resolve()
      return server.io.lookup(entry.sessionID, entry.messageID)
    }, 60_000)
    dispose()
    await looked.promise
    expect(await settledWithin(stored, 0)).toBe(false)
    server.store({ messageID, textPartID: "prt_1", text: "hello" })
    await stored
  })

  test("does not wait for a prompt the engine has answered, or longer than its limit", async () => {
    const missing = async (): Promise<AdmissionLookup> => ({ type: "missing" })
    const refused = setup()
    const gate = refused.server.hold()
    refused.submit("refused")
    const answered = refused.admission.stored(missing, 60_000)
    gate.resolve({ type: "rejected", message: "database is locked", answer: fault("database is locked") })
    await answered
    await refused.admission.stored(missing, 60_000)
    refused.dispose()

    const silent = setup()
    silent.server.hold()
    silent.submit("never answered")
    await silent.admission.stored(() => new Promise(() => {}), 20)
    silent.dispose()
  })
})
