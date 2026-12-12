import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createPromptAdmission, type AdmissionLookup, type AdmissionSend } from "../../src/prompt/admission"
import type { ExecutionHomeDivergence } from "../../src/prompt/execution-home"
import type { SessionArchive } from "@opencode-ai/schema/session-archive"

type Body = { messageID: string; textPartID: string; text: string }
const divergence: ExecutionHomeDivergence = {
  code: "execution-home-elsewhere",
  sessionId: "ses_1",
  machineId: "machine_1",
  machine: "other",
  hostname: null,
  message: "Execution home is elsewhere",
}
const divergenceReply = (divergenceResponseStatus: number | undefined) => ({
  type: "rejected" as const,
  message: divergence.message,
  divergence,
  divergenceResponseStatus,
})

// A server that stores messages by ID the way the session projector does: a second write with the same IDs
// replaces the first one instead of adding another.
function createServer() {
  const messages = new Map<string, string[]>()
  const sends: Body[] = []
  const lookupIDs: string[] = []
  const behaviors: ((body: Body) => Promise<AdmissionSend>)[] = []
  const lookups: Promise<AdmissionLookup>[] = []
  const store = (body: Body) => messages.set(body.messageID, [body.textPartID])
  return {
    messages,
    sends,
    lookupIDs,
    /** Next send stores the message and answers ok. */
    accept: () => behaviors.push(async (body) => (store(body), { type: "ok" })),
    /** Next send stores nothing; the server answers with an error. */
    reject: (message = "database is locked", archive?: SessionArchive.Details) => behaviors.push(async () => ({ type: "rejected", message, archive })),
    diverge: (status: number | undefined) => behaviors.push(async () => divergenceReply(status)),
    /** Next send is stored, but the response is lost on the way back. */
    lose: () => behaviors.push(async (body) => (store(body), { type: "ambiguous", message: "bad gateway" })),
    /** Next send never reaches the server, and nothing comes back. */
    drop: () => behaviors.push(async () => ({ type: "ambiguous", message: "connection reset" })),
    /** Next send stores the message but not its text part, then fails. */
    partial: () =>
      behaviors.push(async (body) => (messages.set(body.messageID, []), { type: "rejected", message: "locked" })),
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
    unreachable: () => lookups.push(Promise.resolve({ type: "error", message: "connection refused" })),
    missing: () => lookups.push(Promise.resolve({ type: "missing" })),
    holdLookup: () => {
      const gate = Promise.withResolvers<AdmissionLookup>()
      lookups.push(gate.promise)
      return gate
    },
    store,
    io: {
      pollMs: 10,
      slowMs: 5,
      async send(body: Body) {
        sends.push(body)
        const next = behaviors.shift()
        if (!next) throw new Error("unexpected send")
        return next(body)
      },
      async lookup(_sessionID: string, messageID: string): Promise<AdmissionLookup> {
        lookupIDs.push(messageID)
        const override = lookups.shift()
        if (override) return override
        const parts = messages.get(messageID)
        return parts ? { type: "found", partIDs: parts } : { type: "missing" }
      },
    },
  }
}

function setup(pollLimit = 50) {
  const server = createServer()
  const { admission, dispose } = createRoot((dispose) => ({
    admission: createPromptAdmission({ ...server.io, pollLimit }),
    dispose,
  }))
  let count = 0
  const submit = (text: string, origin?: { delivery?: boolean; typed?: boolean; firstTypedAttempt?: true }) => {
    count += 1
    const messageID = `msg_${count}`
    const body = { messageID, textPartID: `prt_${count}`, text }
    admission.submit({
      messageID,
      sessionID: "ses_1",
      textPartID: body.textPartID,
      prompt: { input: text, parts: [], mode: "normal" },
      body,
      ...origin,
    })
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
    const id = t.submit("keep me", { typed: true, firstTypedAttempt: true })
    await until(() => t.state(id) === "rejected")
    const entry = t.admission.entries()[0]
    expect(entry.error).toBe("database is locked")
    expect(entry.firstExecutionHomeRefusal).toBeUndefined()
    expect(t.admission.release(id)).toEqual({ input: "keep me", parts: [], mode: "normal" })
    expect(t.admission.entries()).toHaveLength(0)
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })

  test.each([
    ["a positively marked typed gesture", { typed: true, firstTypedAttempt: true }, 409, true],
    ["typing without attempt provenance", { typed: true }, 409, undefined],
    ["provenance without a typed gesture", { firstTypedAttempt: true }, 409, undefined],
    ["missing origin", {}, 409, undefined],
    ["a lookalike with no status", { typed: true, firstTypedAttempt: true }, undefined, undefined],
    ["a lookalike with 502", { typed: true, firstTypedAttempt: true }, 502, undefined],
    ["a lookalike with 403", { typed: true, firstTypedAttempt: true }, 403, undefined],
  ] as const)("a direct execution-home refusal records first-attempt eligibility for %s", async (_source, origin, status, eligible) => {
    const t = setup(0)
    t.server.diverge(status)
    const id = t.submit("keep me", origin)
    await until(() => t.state(id) === "rejected")
    const [rejected] = t.admission.entries()
    expect(rejected.divergence).toEqual(divergence)
    expect(rejected.firstExecutionHomeRefusal).toBe(eligible)
    expect(t.admission.release(id)).toEqual({ input: "keep me", parts: [], mode: "normal" })
    expect(t.admission.entries()).toHaveLength(0)
    expect(t.server.sends).toHaveLength(1)
    expect(t.server.lookupIDs).toEqual([])
    t.dispose()
  })

  test("a delivery with a typed divergence is dropped even if marked as the first typed attempt", async () => {
    const t = setup(0)
    t.server.diverge(409)
    const id = t.submit("from another session", { delivery: true, typed: true, firstTypedAttempt: true })
    await until(() => t.state(id) === undefined)
    expect(t.admission.release(id)).toBeUndefined()
    expect(t.server.sends).toHaveLength(1)
    expect(t.server.lookupIDs).toEqual([])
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

  test("a message stored without its text counts as not sent", async () => {
    const t = setup()
    t.server.partial()
    const id = t.submit("half", { typed: true, firstTypedAttempt: true })
    await until(() => t.state(id) === "rejected")
    expect(t.admission.entries()[0].error).toBe("locked (only partly saved)")
    expect(t.admission.entries()[0].firstExecutionHomeRefusal).toBeUndefined()
    t.dispose()
  })

  test.each([
    ["poll found a partial write", { type: "found", partIDs: [] }, undefined],
    ["poll could not check for a partial write", { type: "error", message: "unreachable" }, undefined],
    ["poll confirmed no write", { type: "missing" }, true],
  ] satisfies [string, AdmissionLookup, true | undefined][])("a typed 409 uses a settled lookup: %s", async (_name, found, eligible) => {
    const t = setup(1)
    const send = t.server.hold()
    const lookup = t.server.holdLookup()
    const id = t.submit("partly saved", { typed: true, firstTypedAttempt: true })
    await until(() => t.server.lookupIDs.length === 1)
    lookup.resolve(found)
    await lookup.promise
    send.resolve(divergenceReply(409))
    await until(() => t.state(id) === "rejected")
    expect(t.admission.entries()[0].divergence).toEqual(divergence)
    expect(t.admission.entries()[0].firstExecutionHomeRefusal).toBe(eligible)
    t.dispose()
  })

  test("a typed 409 restores the draft without arming or waiting on a pending poll", async () => {
    const t = setup(1)
    const send = t.server.hold()
    const lookup = t.server.holdLookup()
    const origin = { typed: true, firstTypedAttempt: true } as const
    const id = t.submit("possibly partly saved", origin)
    try {
      await until(() => t.server.lookupIDs.length === 1)
      send.resolve(divergenceReply(409))
      await until(() => t.state(id) === "rejected")
      const [rejected] = t.admission.entries()
      expect(rejected.divergence).toEqual(divergence)
      expect(rejected.firstExecutionHomeRefusal).toBeUndefined()
      expect(t.admission.release(id)?.input).toBe("possibly partly saved")
      expect(t.server.lookupIDs).toEqual([id])
      expect(t.server.sends).toHaveLength(1)
    } finally {
      lookup.resolve({ type: "found", partIDs: [] })
      t.dispose()
    }
  })

  test("a typed divergence after a same-ID resend restores the draft without first-attempt eligibility", async () => {
    const t = setup(0)
    t.server.lose()
    t.server.unreachable()
    const id = t.submit("maybe stored", { typed: true, firstTypedAttempt: true })
    await until(() => t.state(id) === "unknown")
    expect(t.server.messages.get(id)).toEqual(["prt_1"])

    t.server.missing()
    t.server.diverge(409)
    await t.admission.resend(id)
    const [rejected] = t.admission.entries()
    expect(rejected).toMatchObject({ state: "rejected", typed: true, divergence })
    expect(rejected.firstExecutionHomeRefusal).toBeUndefined()
    expect(t.admission.release(id)).toEqual({ input: "maybe stored", parts: [], mode: "normal" })
    expect(t.admission.entries()).toHaveLength(0)
    const body = { messageID: id, textPartID: "prt_1", text: "maybe stored" }
    expect(t.server.sends).toEqual([body, body])
    expect(t.server.lookupIDs).toEqual([id, id])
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
    const id = t.submit("from another session", { delivery: true })
    await until(() => t.state(id) === undefined)
    expect(t.server.messages.size).toBe(0)
    expect(t.admission.release(id)).toBeUndefined()
    t.dispose()
  })

  test("a delivery whose answer is lost is dropped too, for its sender to look up by ID", async () => {
    const t = setup()
    t.server.drop()
    const id = t.submit("from another session", { delivery: true })
    await until(() => t.state(id) === undefined)
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })

  test("submitting a tracked ID neither sends again nor adds first-attempt provenance", async () => {
    const t = setup(0)
    const gate = t.server.hold()
    const id = t.submit("once", { typed: true })
    t.admission.submit({
      messageID: id,
      sessionID: "ses_1",
      textPartID: "prt_1",
      prompt: { input: "once", parts: [] },
      body: { messageID: id, textPartID: "prt_1", text: "once" },
      typed: true,
      firstTypedAttempt: true,
    })
    expect(t.admission.entries()).toHaveLength(1)
    gate.resolve(divergenceReply(409))
    await until(() => t.state(id) === "rejected")
    expect(t.admission.entries()[0].firstExecutionHomeRefusal).toBeUndefined()
    expect(t.server.sends).toHaveLength(1)
    t.dispose()
  })
})
