import { expect } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { SessionTable } from "@opencode-ai/core/session/sql"
import type { ApprovedActionReceipt } from "@opencode-ai/plugin"
import { eq } from "drizzle-orm"
import { Deferred, Effect } from "effect"
import { SessionPrompt } from "@/session/prompt"
import { MessageID, type SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { human, it, transferFence, withSession } from "./approved-action-fixture"

const fence = Effect.fnUntraced(function* (sessionID: SessionID, transfer = false) {
  const previous = process.env.VIBETERM_MACHINE_ID
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
    else process.env.VIBETERM_MACHINE_ID = previous
  }))
  process.env.VIBETERM_MACHINE_ID = "engine-local"
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const { metadata } = yield* sessions.get(sessionID)
  const authority = transfer ? transferFence(sessionID, "moved") : {
    lastExecution: {
      sessionId: sessionID, executionId: "prior-execution", machineId: "engine-remote",
      machine: "remote", hostname: null, platform: process.platform, at: 10,
    },
  }
  yield* db.update(SessionTable).set({ metadata: { ...metadata, vibeterm: authority } })
    .where(eq(SessionTable.id, sessionID)).run()
})

const admissions = {
  prompt: (prompt: SessionPrompt.Interface, sessionID: SessionID) =>
    prompt.prompt({ ...human(sessionID, "do not admit"), unpause: true, unarchive: true }).pipe(Effect.result),
  noReply: (prompt: SessionPrompt.Interface, sessionID: SessionID) =>
    prompt.prompt({ ...human(sessionID, "do not store"), noReply: true }).pipe(Effect.result),
  loop: (prompt: SessionPrompt.Interface, sessionID: SessionID) => prompt.loop({ sessionID }).pipe(Effect.result),
  command: (prompt: SessionPrompt.Interface, sessionID: SessionID) =>
    prompt.command({ sessionID, command: "init", arguments: "", unarchive: true }).pipe(Effect.result),
  shell: (prompt: SessionPrompt.Interface, sessionID: SessionID) =>
    prompt.shell({ sessionID, agent: "build", command: "printf not-admitted", unarchive: true }).pipe(Effect.result),
  sendNow: (prompt: SessionPrompt.Interface, sessionID: SessionID) => prompt.sendNow(sessionID).pipe(Effect.result),
  unpause: (prompt: SessionPrompt.Interface, sessionID: SessionID) => prompt.unpause({ sessionID }).pipe(Effect.result),
}

for (const [name, admit] of Object.entries(admissions)) {
  it.live(`${name} refuses a replica before changing session, status, or history`, () =>
    withSession(({ llm, sessionID }) => Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const status = yield* SessionStatus.Service
      yield* prompt.prompt({ ...human(sessionID, "prior history"), noReply: true })
      if (name === "unpause") yield* prompt.pause({ sessionID })
      yield* fence(sessionID)
      const before = yield* sessions.get(sessionID)
      const history = yield* sessions.messages({ sessionID })
      const state = yield* status.get(sessionID)
      yield* llm.text("not requested")

      expect(yield* admit(prompt, sessionID)).toMatchObject({
        _tag: "Failure", failure: { _tag: "WrongExecutionHome", sessionId: sessionID, machineId: "engine-remote" },
      })
      expect(yield* sessions.get(sessionID)).toEqual(before)
      expect(yield* sessions.messages({ sessionID })).toEqual(history)
      expect(yield* status.get(sessionID)).toEqual(state)
      expect(yield* llm.calls).toBe(0)
    })),
  )
}

for (const replied of [false, true]) {
  it.live(`an exact-ID retry on a fenced copy refuses even with a stored ${replied ? "reply" : "user message"}`, () =>
    withSession(({ llm, sessionID }) => Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const input = human(sessionID, "first send")
      if (replied) yield* llm.text("first reply")
      yield* prompt.prompt({ ...input, noReply: !replied })
      yield* fence(sessionID, true)
      const before = yield* sessions.messages({ sessionID })
      const accepted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()

      const result = yield* prompt.prompt(input, accepted).pipe(Effect.result)
      const admission = yield* Deferred.await(accepted).pipe(Effect.result)

      const refusal = { _tag: "Failure", failure: { _tag: "WrongExecutionHome", sessionId: sessionID } }
      expect(result).toMatchObject(refusal)
      expect(admission).toMatchObject(refusal)
      expect(yield* sessions.messages({ sessionID })).toEqual(before)
      expect(yield* llm.calls).toBe(replied ? 1 : 0)
    })),
  )
}

it.live("an approved receipt is neither stored nor woken on a last-execution replica", () =>
  withSession(({ llm, sessionID }) => Effect.gen(function* () {
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    yield* fence(sessionID)
    yield* llm.text("not requested")
    const receipt = {
      sessionID,
      actionID: "qac_FixtureRun01",
      messageID: MessageID.ascending(),
      outcome: { kind: "exited", exitCode: 0, output: "completed elsewhere" },
    } satisfies ApprovedActionReceipt

    expect(yield* prompt.settleApprovedAction(receipt)).toEqual({ kind: "refused", reason: "stale-owner" })
    expect(yield* sessions.messages({ sessionID })).toEqual([])
    expect(yield* llm.calls).toBe(0)
  })),
)

it.live("orphan recovery leaves the inherited pause intact when the child lives elsewhere", () =>
  withSession(({ sessionID }) => Effect.gen(function* () {
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { db } = yield* Database.Service
    const child = yield* sessions.create({ parentID: sessionID })
    yield* prompt.pause({ sessionID })
    yield* fence(child.id)
    const before = yield* sessions.get(child.id)
    yield* db.update(SessionTable).set({ metadata: null }).where(eq(SessionTable.id, sessionID)).run()

    expect(yield* prompt.unpause({ sessionID }).pipe(Effect.result)).toMatchObject({
      _tag: "Failure", failure: { _tag: "WrongExecutionHome", sessionId: child.id },
    })
    expect(yield* sessions.get(child.id)).toEqual(before)
  })),
)
