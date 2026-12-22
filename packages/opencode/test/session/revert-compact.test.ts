import { describe, expect } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import fs from "fs/promises"
import path from "path"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Effect, Option, Schema } from "effect"
import { Session } from "@/session/session"
import { SessionSummary } from "@/session/summary"

import { SessionRevert } from "../../src/session/revert"
import { ParkedChildResubmission } from "../../src/session/parked-child-resubmission"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Global } from "@opencode-ai/core/global"
import { Hash } from "@opencode-ai/core/util/hash"
import { existsSync } from "fs"
import { $ } from "bun"
import { MessageV2 } from "../../src/session/message-v2"
import { Snapshot } from "../../src/snapshot"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Session.node,
      SessionRevert.node,
      SessionSummary.node,
      Snapshot.node,
      SessionProjector.node,
      CrossSpawnSpawner.node,
      EventV2Bridge.node,
    ]),
  ),
)

const user = Effect.fn("test.user")(function* (sessionID: SessionID, agent = "default") {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user" as const,
    sessionID,
    agent,
    model: { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-4") },
    time: { created: Date.now() },
  })
})

const userAt = Effect.fn("test.userAt")(function* (sessionID: SessionID, id: string, created: number) {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.make(id),
    role: "user" as const,
    sessionID,
    agent: "default",
    model: { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-4") },
    time: { created },
  })
})

const assistant = Effect.fn("test.assistant")(function* (sessionID: SessionID, parentID: MessageID, dir: string) {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "assistant" as const,
    sessionID,
    mode: "default",
    agent: "default",
    path: { cwd: dir, root: dir },
    cost: 0,
    tokens: { output: 0, input: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ModelV2.ID.make("gpt-4"),
    providerID: ProviderV2.ID.make("openai"),
    parentID,
    time: { created: Date.now() },
    finish: "end_turn",
  })
})

const text = Effect.fn("test.text")(function* (sessionID: SessionID, messageID: MessageID, content: string) {
  const session = yield* Session.Service
  return yield* session.updatePart({
    id: PartID.ascending(),
    messageID,
    sessionID,
    type: "text" as const,
    text: content,
  })
})

it.instance("applying a source revert removes historical links even when their recorded time predates the source", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const revert = yield* SessionRevert.Service
    const session = yield* sessions.create({ title: "Linked history" })
    const keep = yield* userAt(session.id, "msg_aaa", 1)
    const source = yield* userAt(session.id, "msg_bbb", 3)
    const link = yield* sessions.createMessage({ ...source, id: MessageID.make("msg_ccc"), time: { created: 2 }, resubmittedFrom: source.id })
    const reply = yield* assistant(session.id, link.id, session.directory)
    yield* sessions.updateMessage({ ...reply, time: { created: 2 } })

    yield* revert.revert({ sessionID: session.id, messageID: source.id, files: false })
    yield* revert.apply({ sessionID: session.id })

    expect((yield* sessions.messages({ sessionID: session.id })).map(({ info }) => info.id)).toEqual([keep.id])
  }),
)

it.instance("applying a revert drops the resubmission receipts of the messages it removed", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const revert = yield* SessionRevert.Service
    const session = yield* sessions.create({ title: "Linked receipts" })
    const keep = yield* userAt(session.id, "msg_aaa", 1)
    const kept = yield* sessions.createMessage({ ...keep, id: MessageID.make("msg_aab"), time: { created: 2 }, resubmittedFrom: keep.id })
    const source = yield* userAt(session.id, "msg_bbb", 3)
    const link = yield* sessions.createMessage({ ...source, id: MessageID.make("msg_ccc"), time: { created: 4 }, resubmittedFrom: source.id })
    const receipt = (messageID: MessageID, sourceID: MessageID): ParkedChildResubmission.Receipt => ({
      operationID: `op-${messageID}`, fingerprint: messageID, messageID, retryUserID: sourceID, sourceID,
      selection: { agent: "default", model: { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-4") } },
      sourceDigest: "digest", constraintsDigest: "constraints", waiterID: "waiter", state: "settled",
      fence: { machineId: "revert-fixture", authority: { kind: "execution", epoch: 0 }, deadlineMs: 1 },
    })
    yield* ParkedChildResubmission.write(sessions, yield* sessions.get(session.id),
      [receipt(kept.id, keep.id), receipt(link.id, source.id)])

    yield* revert.revert({ sessionID: session.id, messageID: source.id, files: false })
    yield* revert.apply({ sessionID: session.id })

    expect(ParkedChildResubmission.receipts(yield* sessions.get(session.id))?.map(({ messageID }) => messageID)).toEqual([kept.id])
  }),
)

const tool = Effect.fn("test.tool")(function* (
  sessionID: SessionID,
  messageID: MessageID,
  metadata: SessionV1.ToolStateCompleted["metadata"] = {},
) {
  const session = yield* Session.Service
  const id = PartID.ascending()
  return yield* session.updatePart({
    id,
    messageID,
    sessionID,
    type: "tool" as const,
    tool: "bash",
    callID: id,
    state: {
      status: "completed" as const,
      input: {},
      output: "done",
      title: "",
      metadata,
      time: { start: 0, end: 1 },
    },
  })
})

const read = (file: string) => Effect.promise(() => fs.readFile(file, "utf-8"))
const write = (file: string, text: string) => Effect.promise(() => fs.writeFile(file, text))

const tokens = {
  input: 0,
  output: 0,
  reasoning: 0,
  cache: { read: 0, write: 0 },
}

describe("revert + compact workflow", () => {
  it.live(
    "should properly handle compact command after revert",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sessionID = info.id

          const userMsg1 = yield* session.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID,
            agent: "default",
            model: {
              providerID: ProviderV2.ID.make("openai"),
              modelID: ModelV2.ID.make("gpt-4"),
            },
            time: {
              created: Date.now(),
            },
          })

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: userMsg1.id,
            sessionID,
            type: "text",
            text: "Hello, please help me",
          })

          const assistantMsg1: SessionV1.Assistant = {
            id: MessageID.ascending(),
            role: "assistant",
            sessionID,
            mode: "default",
            agent: "default",
            path: {
              cwd: dir,
              root: dir,
            },
            cost: 0,
            tokens: {
              output: 0,
              input: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: ModelV2.ID.make("gpt-4"),
            providerID: ProviderV2.ID.make("openai"),
            parentID: userMsg1.id,
            time: {
              created: Date.now(),
            },
            finish: "end_turn",
          }
          yield* session.updateMessage(assistantMsg1)

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: assistantMsg1.id,
            sessionID,
            type: "text",
            text: "Sure, I'll help you!",
          })

          const userMsg2 = yield* session.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID,
            agent: "default",
            model: {
              providerID: ProviderV2.ID.make("openai"),
              modelID: ModelV2.ID.make("gpt-4"),
            },
            time: {
              created: Date.now(),
            },
          })

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: userMsg2.id,
            sessionID,
            type: "text",
            text: "What's the capital of France?",
          })

          const assistantMsg2: SessionV1.Assistant = {
            id: MessageID.ascending(),
            role: "assistant",
            sessionID,
            mode: "default",
            agent: "default",
            path: {
              cwd: dir,
              root: dir,
            },
            cost: 0,
            tokens: {
              output: 0,
              input: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: ModelV2.ID.make("gpt-4"),
            providerID: ProviderV2.ID.make("openai"),
            parentID: userMsg2.id,
            time: {
              created: Date.now(),
            },
            finish: "end_turn",
          }
          yield* session.updateMessage(assistantMsg2)

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: assistantMsg2.id,
            sessionID,
            type: "text",
            text: "The capital of France is Paris.",
          })

          let messages = yield* session.messages({ sessionID })
          expect(messages.length).toBe(4)
          const messageIds = messages.map((m) => m.info.id)
          expect(messageIds).toContain(userMsg1.id)
          expect(messageIds).toContain(userMsg2.id)
          expect(messageIds).toContain(assistantMsg1.id)
          expect(messageIds).toContain(assistantMsg2.id)

          yield* revert.revert({
            sessionID,
            messageID: userMsg2.id,
          })

          let sessionInfo = yield* session.get(sessionID)
          expect(sessionInfo.revert).toBeDefined()
          expect(sessionInfo.revert?.messageID).toBeDefined()

          messages = yield* session.messages({ sessionID })
          expect(messages.length).toBe(4)

          yield* revert.cleanup(sessionInfo)

          messages = yield* session.messages({ sessionID })
          const remainingIds = messages.map((m) => m.info.id)
          expect(messages.length).toBeLessThan(4)
          expect(remainingIds).not.toContain(userMsg2.id)
          expect(remainingIds).not.toContain(assistantMsg2.id)

          sessionInfo = yield* session.get(sessionID)
          expect(sessionInfo.revert).toBeUndefined()

          yield* session.remove(sessionID)
        }),
      { git: true },
    ),
  )

  it.live(
    "should properly clean up revert state before creating compaction message",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sessionID = info.id

          const userMsg = yield* session.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID,
            agent: "default",
            model: {
              providerID: ProviderV2.ID.make("openai"),
              modelID: ModelV2.ID.make("gpt-4"),
            },
            time: {
              created: Date.now(),
            },
          })

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: userMsg.id,
            sessionID,
            type: "text",
            text: "Hello",
          })

          const assistantMsg: SessionV1.Assistant = {
            id: MessageID.ascending(),
            role: "assistant",
            sessionID,
            mode: "default",
            agent: "default",
            path: {
              cwd: dir,
              root: dir,
            },
            cost: 0,
            tokens: {
              output: 0,
              input: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: ModelV2.ID.make("gpt-4"),
            providerID: ProviderV2.ID.make("openai"),
            parentID: userMsg.id,
            time: {
              created: Date.now(),
            },
            finish: "end_turn",
          }
          yield* session.updateMessage(assistantMsg)

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: assistantMsg.id,
            sessionID,
            type: "text",
            text: "Hi there!",
          })

          yield* revert.revert({
            sessionID,
            messageID: userMsg.id,
          })

          let sessionInfo = yield* session.get(sessionID)
          expect(sessionInfo.revert).toBeDefined()

          yield* revert.cleanup(sessionInfo)

          sessionInfo = yield* session.get(sessionID)
          expect(sessionInfo.revert).toBeUndefined()

          const messages = yield* session.messages({ sessionID })
          expect(messages.length).toBe(0)

          yield* session.remove(sessionID)
        }),
      { git: true },
    ),
  )

  it.live(
    "cleanup with partID removes parts from the revert point onward",
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sid = info.id

          const u1 = yield* user(sid)
          const p1 = yield* text(sid, u1.id, "first part")
          const p2 = yield* tool(sid, u1.id)
          yield* text(sid, u1.id, "third part")

          yield* session.setRevert({
            sessionID: sid,
            revert: { messageID: u1.id, partID: p2.id },
            summary: { additions: 0, deletions: 0, files: 0 },
          })

          const state = yield* session.get(sid)
          yield* revert.cleanup(state)

          const msgs = yield* session.messages({ sessionID: sid })
          expect(msgs.length).toBe(1)
          expect(msgs[0].parts.length).toBe(1)
          expect(msgs[0].parts[0].id).toBe(p1.id)

          const cleared = yield* session.get(sid)
          expect(cleared.revert).toBeUndefined()
        }),
      { git: true },
    ),
  )

  it.live(
    "cleanup removes messages after revert point but keeps earlier ones",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sid = info.id

          const u1 = yield* user(sid)
          yield* text(sid, u1.id, "hello")
          const a1 = yield* assistant(sid, u1.id, dir)
          yield* text(sid, a1.id, "hi back")

          const u2 = yield* user(sid)
          yield* text(sid, u2.id, "second question")
          const a2 = yield* assistant(sid, u2.id, dir)
          yield* text(sid, a2.id, "second answer")

          yield* session.setRevert({
            sessionID: sid,
            revert: { messageID: u2.id },
            summary: { additions: 0, deletions: 0, files: 0 },
          })

          const state = yield* session.get(sid)
          yield* revert.cleanup(state)

          const msgs = yield* session.messages({ sessionID: sid })
          const ids = msgs.map((m) => m.info.id)
          expect(ids).toContain(u1.id)
          expect(ids).toContain(a1.id)
          expect(ids).not.toContain(u2.id)
          expect(ids).not.toContain(a2.id)
        }),
      { git: true },
    ),
  )

  it.live(
    "reverts chronological suffixes on both sides of mixed message ID ordering",
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const ids = ["msg_z9-before", "msg_z1-before-wrap", "msg_a0-after-wrap", "msg_a1-after"]

          const run = Effect.fn("test.mixedIDRevert")(function* (target: number) {
            const info = yield* session.create({})
            for (const [index, id] of ids.entries()) {
              const message = yield* userAt(info.id, id, index + 1)
              yield* text(info.id, message.id, id)
            }

            const reverted = yield* revert.revert({
              sessionID: info.id,
              messageID: MessageID.make(ids[target]!),
            })
            yield* revert.cleanup(reverted)
            const remaining = yield* session.messages({ sessionID: info.id })
            yield* session.remove(info.id)
            return remaining.map((msg) => msg.info.time.created)
          })

          expect(yield* run(1)).toEqual([1])
          expect(yield* run(2)).toEqual([1, 2])
        }),
      { git: true },
    ),
  )

  it.live(
    "cleanup is a no-op when session has no revert state",
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sid = info.id

          const u1 = yield* user(sid)
          yield* text(sid, u1.id, "hello")

          const state = yield* session.get(sid)
          expect(state.revert).toBeUndefined()
          yield* revert.cleanup(state)

          const msgs = yield* session.messages({ sessionID: sid })
          expect(msgs.length).toBe(1)
        }),
      { git: true },
    ),
  )

  it.live(
    "restore messages in sequential order",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service

          yield* write(path.join(dir, "a.txt"), "a0")
          yield* write(path.join(dir, "b.txt"), "b0")
          yield* write(path.join(dir, "c.txt"), "c0")

          const info = yield* session.create({})
          const sid = info.id

          const turn = Effect.fn("test.turn")(function* (file: string, next: string) {
            const u = yield* user(sid)
            yield* text(sid, u.id, `${file}:${next}`)
            const a = yield* assistant(sid, u.id, dir)
            const before = yield* snapshot.track()
            if (!before) throw new Error("expected snapshot")
            yield* write(path.join(dir, file), next)
            const after = yield* snapshot.track()
            if (!after) throw new Error("expected snapshot")
            const patch = yield* snapshot.patch(before)
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "step-start",
              snapshot: before,
            })
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "step-finish",
              reason: "stop",
              snapshot: after,
              cost: 0,
              tokens,
            })
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "patch",
              hash: patch.hash,
              files: patch.files,
            })
            return u.id
          })

          const first = yield* turn("a.txt", "a1")
          const second = yield* turn("b.txt", "b2")
          const third = yield* turn("c.txt", "c3")

          yield* revert.revert({
            sessionID: sid,
            messageID: first,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(first)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a0")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")
          expect(yield* read(path.join(dir, "c.txt"))).toBe("c0")

          yield* revert.revert({
            sessionID: sid,
            messageID: second,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(second)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")
          expect(yield* read(path.join(dir, "c.txt"))).toBe("c0")

          yield* revert.revert({
            sessionID: sid,
            messageID: third,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(third)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b2")
          expect(yield* read(path.join(dir, "c.txt"))).toBe("c0")

          yield* revert.unrevert({
            sessionID: sid,
          })
          expect((yield* session.get(sid)).revert).toBeUndefined()
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b2")
          expect(yield* read(path.join(dir, "c.txt"))).toBe("c3")
        }),
      { git: true },
    ),
  )

  it.live(
    "restore same file in sequential order",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service

          yield* write(path.join(dir, "a.txt"), "a0")

          const info = yield* session.create({})
          const sid = info.id

          const turn = Effect.fn("test.turnSame")(function* (next: string) {
            const u = yield* user(sid)
            yield* text(sid, u.id, `a.txt:${next}`)
            const a = yield* assistant(sid, u.id, dir)
            const before = yield* snapshot.track()
            if (!before) throw new Error("expected snapshot")
            yield* write(path.join(dir, "a.txt"), next)
            const after = yield* snapshot.track()
            if (!after) throw new Error("expected snapshot")
            const patch = yield* snapshot.patch(before)
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "step-start",
              snapshot: before,
            })
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "step-finish",
              reason: "stop",
              snapshot: after,
              cost: 0,
              tokens,
            })
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "patch",
              hash: patch.hash,
              files: patch.files,
            })
            return u.id
          })

          const first = yield* turn("a1")
          const second = yield* turn("a2")
          const third = yield* turn("a3")
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a3")

          yield* revert.revert({
            sessionID: sid,
            messageID: first,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(first)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a0")

          yield* revert.revert({
            sessionID: sid,
            messageID: second,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(second)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")

          yield* revert.revert({
            sessionID: sid,
            messageID: third,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(third)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a2")

          yield* revert.unrevert({
            sessionID: sid,
          })
          expect((yield* session.get(sid)).revert).toBeUndefined()
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a3")
        }),
      { git: true },
    ),
  )

  const fileStep = Effect.fn("test.fileStep")(function* (
    a: SessionV1.Assistant,
    file: string,
    change: { readonly next: string; readonly skipped?: boolean },
  ) {
    const session = yield* Session.Service
    const snapshot = yield* Snapshot.Service
    const before = change.skipped ? undefined : yield* snapshot.track()
    if (!change.skipped && !before) throw new Error("expected snapshot")
    const owner = { messageID: a.id, sessionID: a.sessionID }
    yield* session.updatePart({ ...owner, id: PartID.ascending(), type: "step-start", snapshot: before })
    yield* write(file, change.next)
    yield* tool(a.sessionID, a.id, change.skipped ? { engine: { snapshot: "skipped" } } : {})
    const cutoff = yield* text(a.sessionID, a.id, `wrote ${path.basename(file)}`)
    const after = change.skipped ? undefined : yield* snapshot.track()
    if (!change.skipped && !after) throw new Error("expected snapshot")
    yield* session.updatePart({
      ...owner,
      id: PartID.ascending(),
      type: "step-finish",
      reason: "stop",
      snapshot: after,
      cost: 0,
      tokens,
    })
    if (before) {
      const patch = yield* snapshot.patch(before)
      yield* session.updatePart({
        ...owner,
        id: PartID.ascending(),
        type: "patch",
        hash: patch.hash,
        files: patch.files,
      })
    }
    return cutoff.id
  })

  const fileTurns = (dir: string, sid: SessionID) =>
    Effect.fn("test.fileTurn")(function* (file: string, next: string, skipped = false) {
      const u = yield* user(sid)
      yield* text(sid, u.id, `${file}:${next}`)
      const a = yield* assistant(sid, u.id, dir)
      yield* fileStep(a, path.join(dir, file), { next, skipped })
      return u.id
    })

  for (const scope of ["prompt", "part"]) {
    it.live(
      `file revert refuses a skipped snapshot at the ${scope} cutoff without changing an armed revert`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const bridge = yield* EventV2Bridge.Service
            const file = path.join(dir, "a.txt")
            yield* write(file, "original")
            const sid = (yield* session.create({})).id
            const u = yield* user(sid)
            yield* text(sid, u.id, "edit a.txt")
            const a = yield* assistant(sid, u.id, dir)
            yield* fileStep(a, file, { next: "tracked edit" })
            const skippedCutoff = yield* fileStep(a, file, { next: "untracked edit", skipped: true })
            const safeCutoff = yield* fileStep(a, file, { next: "later edit" })

            const safe = yield* revert.revert({ sessionID: sid, messageID: a.id, partID: safeCutoff })
            expect(safe.revert?.partID).toBe(safeCutoff)
            expect(safe.revert?.snapshot).toBeString()
            expect(yield* read(file)).toBe("untracked edit")
            yield* write(file, "edited while revert is armed")

            const errors: string[] = []
            const decodeError = Schema.decodeUnknownOption(Session.Event.Error.data)
            const off = yield* bridge.listen((event) => {
              if (event.type !== Session.Event.Error.type) return Effect.void
              const data = decodeError(event.data)
              if (Option.isSome(data) && data.value.sessionID === sid && data.value.error?.name === "UnknownError") {
                errors.push(data.value.error.data.message)
              }
              return Effect.void
            })
            yield* Effect.addFinalizer(() => off)

            const target = scope === "prompt" ? { messageID: u.id } : { messageID: a.id, partID: skippedCutoff }
            const error = yield* Effect.flip(revert.revert({ sessionID: sid, ...target }))

            expect(yield* read(file)).toBe("edited while revert is armed")
            expect((yield* session.get(sid)).revert).toEqual(safe.revert)
            expect(error).toBeInstanceOf(SessionRevert.NoUndoSnapshot)
            expect(error.message).toMatch(/^No undo snapshot exists\b/)
            expect(errors).toEqual([error.message])
          }),
        { git: true },
      ),
    )
  }

  it.live(
    "aggregate summary clears an earlier diff rather than spanning a skipped snapshot",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const summary = yield* SessionSummary.Service
          const file = path.join(dir, "a.txt")
          yield* write(file, "original\n")
          const sid = (yield* session.create({})).id
          const u = yield* user(sid)
          const a = yield* assistant(sid, u.id, dir)
          const input = { sessionID: sid, messageID: u.id }
          yield* fileStep(a, file, { next: "tracked edit\n" })
          yield* summary.summarize(input)
          expect((yield* summary.diff(input)).map((diff) => diff.file)).toEqual(["a.txt"])
          yield* fileStep(a, file, { next: "untracked edit\n", skipped: true })
          yield* fileStep(a, file, { next: "later edit\n" })

          yield* summary.summarize(input)

          expect(yield* summary.diff(input)).toEqual([])
        }),
      { git: true },
    ),
  )

  it.live(
    "a messages-only revert leaves files alone and stores no snapshot, so unrevert restores messages only",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          yield* write(path.join(dir, "a.txt"), "a0")
          const sid = (yield* session.create({})).id
          const turn = fileTurns(dir, sid)
          const first = yield* turn("a.txt", "a1")
          yield* turn("a.txt", "a2")

          yield* revert.revert({ sessionID: sid, messageID: first, files: false })
          expect((yield* session.get(sid)).revert).toEqual({ messageID: first })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a2")

          yield* write(path.join(dir, "a.txt"), "edited after the revert")
          yield* revert.unrevert({ sessionID: sid })
          expect((yield* session.get(sid)).revert).toBeUndefined()
          expect(yield* read(path.join(dir, "a.txt"))).toBe("edited after the revert")
        }),
      { git: true },
    ),
  )

  it.live(
    "a messages-only revert across a skipped snapshot keeps an existing file revert's undo snapshot",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          yield* write(path.join(dir, "a.txt"), "a0")
          yield* write(path.join(dir, "b.txt"), "b0")
          const sid = (yield* session.create({})).id
          const turn = fileTurns(dir, sid)
          const first = yield* turn("a.txt", "a1", true)
          const second = yield* turn("b.txt", "b2")

          yield* revert.revert({ sessionID: sid, messageID: second })
          const armed = (yield* session.get(sid)).revert
          expect(armed?.snapshot).toBeString()
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")

          yield* revert.revert({ sessionID: sid, messageID: first, files: false })
          expect((yield* session.get(sid)).revert).toEqual({ messageID: first, snapshot: armed?.snapshot, diff: armed?.diff })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")

          yield* revert.unrevert({ sessionID: sid })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b2")
        }),
      { git: true },
    ),
  )

  it.live(
    "a messages-only revert of an answer reverts to the prompt it answers",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const sid = (yield* session.create({})).id
          const u = yield* user(sid)
          yield* text(sid, u.id, "question")
          const a = yield* assistant(sid, u.id, dir)
          yield* text(sid, a.id, "answer")

          yield* revert.revert({ sessionID: sid, messageID: a.id, files: false })
          expect((yield* session.get(sid)).revert).toEqual({ messageID: u.id })
        }),
      { git: true },
    ),
  )

  it.live(
    "a revert whose snapshot was pruned keeps the files and says which",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service
          const bridge = yield* EventV2Bridge.Service
          const errors: string[] = []
          const off = yield* bridge.listen((event) => {
            if (event.type !== Session.Event.Error.type) return Effect.void
            const data = event.data as typeof Session.Event.Error.data.Type
            if (data.error?.name === "UnknownError") errors.push(String(data.error.data.message))
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)

          yield* write(path.join(dir, "a.txt"), "a0")
          const sid = (yield* session.create({})).id
          const u = yield* user(sid)
          yield* text(sid, u.id, "edit a.txt")
          const a = yield* assistant(sid, u.id, dir)
          const before = yield* snapshot.track()
          if (!before) throw new Error("expected snapshot")
          yield* write(path.join(dir, "a.txt"), "a1")
          const patch = yield* snapshot.patch(before)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: a.id,
            sessionID: sid,
            type: "patch",
            hash: patch.hash,
            files: patch.files,
          })

          const root = path.join(Global.Path.data, "snapshot")
          const gitdir = (yield* Effect.promise(() => fs.readdir(root)))
            .map((project) => path.join(root, project, Hash.fast(dir)))
            .find((candidate) => existsSync(candidate))
          if (!gitdir) throw new Error("no snapshot store")
          yield* Effect.promise(() => $`git --git-dir ${gitdir} gc --quiet --prune=now`.quiet())

          yield* revert.revert({ sessionID: sid, messageID: u.id })

          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect((yield* session.get(sid)).revert?.messageID).toBe(u.id)
          expect(errors).toEqual([
            "Revert kept 1 file as is because the snapshot store no longer has the earlier version: a.txt",
          ])
        }),
      { git: true },
    ),
  )

  it.live(
    "exact reverts from a step inside a turn, keeping the steps before it with their tool results",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const { id: sessionID } = yield* session.create({})
          const prompt = yield* user(sessionID)
          yield* text(sessionID, prompt.id, "do it")
          const first = yield* assistant(sessionID, prompt.id, dir)
          yield* tool(sessionID, first.id)
          const second = yield* assistant(sessionID, prompt.id, dir)
          yield* tool(sessionID, second.id)
          const third = yield* assistant(sessionID, prompt.id, dir)
          yield* text(sessionID, third.id, "done")

          const usual = yield* revert.revert({ sessionID, messageID: second.id, files: false })
          expect(usual.revert?.messageID).toBe(prompt.id)

          for (const files of [false, true]) {
            const exact = yield* revert.revert({ sessionID, messageID: second.id, files, exact: true })
            expect(exact.revert).toMatchObject({ messageID: second.id })
            expect(exact.revert?.partID).toBeUndefined()
          }
          yield* revert.apply({ sessionID })

          const kept = yield* session.messages({ sessionID })
          expect(kept.map((msg) => msg.info.id)).toEqual([prompt.id, first.id])
          expect(kept[1].parts.map((part) => part.type === "tool" && part.state.status)).toEqual(["completed"])
        }),
      { git: true },
    ),
  )

  it.live(
    "an exact revert with files undoes the steps from there on, and redo puts their files back",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service
          const { id: sessionID } = yield* session.create({})
          const prompt = yield* user(sessionID)
          yield* text(sessionID, prompt.id, "do it")
          const contents = () => Effect.forEach(["a.txt", "b.txt"], (file) => read(path.join(dir, file)))
          const step = Effect.fnUntraced(function* (file: string) {
            const message = yield* assistant(sessionID, prompt.id, dir)
            yield* write(path.join(dir, file), "before")
            const before = yield* snapshot.track()
            if (!before) throw new Error("expected snapshot")
            yield* write(path.join(dir, file), "after")
            const part = { messageID: message.id, sessionID }
            yield* session.updatePart({ ...part, id: PartID.ascending(), type: "step-start", snapshot: before })
            yield* session.updatePart({
              ...part,
              ...(yield* snapshot.patch(before)),
              id: PartID.ascending(),
              type: "patch",
            })
            return message.id
          })
          const first = yield* step("a.txt")
          const second = yield* step("b.txt")

          const reverted = yield* revert.revert({ sessionID, messageID: second, exact: true })
          expect(reverted.revert).toMatchObject({ messageID: second, snapshot: expect.any(String) })
          expect(yield* contents()).toEqual(["after", "before"])

          expect((yield* revert.unrevert({ sessionID })).revert).toBeUndefined()
          expect(yield* contents()).toEqual(["after", "after"])
          expect((yield* session.messages({ sessionID })).map((msg) => msg.info.id)).toEqual([prompt.id, first, second])
        }),
      { git: true },
    ),
  )
})
