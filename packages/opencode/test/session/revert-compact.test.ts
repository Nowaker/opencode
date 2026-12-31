import { describe, expect } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import fs from "fs/promises"
import path from "path"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Effect, Layer, Option, Schema } from "effect"
import type { Hooks } from "@opencode-ai/plugin"
import { BackgroundJob } from "@/background/job"
import { Plugin } from "@/plugin"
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
import { listRemoved, recoverRemoved, type Undo } from "../../src/snapshot/removed"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { provideInstance, provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"

type Fetch = NonNullable<Hooks["snapshot.fetch"]>
/** What a plugin does when an undo lacks snapshots that another machine has. Set by a test, which also puts it back. */
let fetch: Fetch | undefined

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
      BackgroundJob.node,
    ]),
    [
      [
        Plugin.node,
        Layer.mock(Plugin.Service, {
          trigger: ((name: string, input: Parameters<Fetch>[0], output: Parameters<Fetch>[1]) =>
            Effect.promise(async () => {
              if (name === "snapshot.fetch") await fetch?.(input, output)
              return output
            })) as Plugin.Interface["trigger"],
        }),
      ],
    ],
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

const receipt = (messageID: MessageID, sourceID: MessageID, admittedAt: number): ParkedChildResubmission.Receipt => ({
  operationID: `op-${messageID}`, fingerprint: messageID, messageID, retryUserID: sourceID, sourceID,
  selection: { agent: "default", model: { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-4") } },
  sourceDigest: "digest", constraintsDigest: "constraints", waiterID: "waiter", state: "settled", admittedAt,
  fence: { machineId: "revert-fixture", authority: { kind: "execution", epoch: 0 }, deadlineMs: 1 },
})

it.instance("applying a source revert removes a linked input and its replies even when their recorded time predates the source", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const revert = yield* SessionRevert.Service
    const session = yield* sessions.create({ title: "Linked history" })
    const keep = yield* userAt(session.id, "msg_aaa", 1)
    const source = yield* userAt(session.id, "msg_bbb", 3)
    const link = yield* sessions.createMessage({ ...source, id: MessageID.make("msg_ccc"), time: { created: 2 }, resubmittedFrom: source.id })
    const reply = yield* assistant(session.id, link.id, session.directory)
    yield* sessions.updateMessage({ ...reply, time: { created: 2 } })
    yield* ParkedChildResubmission.write(sessions, yield* sessions.get(session.id), [receipt(link.id, source.id, 2)])

    yield* revert.revert({ sessionID: session.id, messageID: source.id, files: false })
    yield* revert.apply({ sessionID: session.id })

    expect((yield* sessions.messages({ sessionID: session.id })).map(({ info }) => info.id)).toEqual([keep.id])
    expect(ParkedChildResubmission.receipts(yield* sessions.get(session.id))).toEqual([])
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
    yield* ParkedChildResubmission.write(sessions, yield* sessions.get(session.id),
      [receipt(kept.id, keep.id, 2), receipt(link.id, source.id, 4)])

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
    change: { readonly next: string; readonly skipped?: boolean; readonly also?: () => Promise<void> },
  ) {
    const session = yield* Session.Service
    const snapshot = yield* Snapshot.Service
    const before = change.skipped ? undefined : yield* snapshot.track()
    if (!change.skipped && !before) throw new Error("expected snapshot")
    const owner = { messageID: a.id, sessionID: a.sessionID }
    yield* session.updatePart({ ...owner, id: PartID.ascending(), type: "step-start", snapshot: before })
    yield* write(file, change.next)
    if (change.also) yield* Effect.promise(change.also)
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
      // The processor stores no patch without files.
      if (!patch.files.length) return cutoff.id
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

  it.live(
    "a revert whose snapshot failed does not block a later one with file changes",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const file = path.join(dir, "a.txt")
          yield* write(file, "a0")
          const sid = (yield* session.create({})).id
          const u1 = yield* fileTurns(dir, sid)("a.txt", "a1")
          const u2 = yield* user(sid)
          yield* text(sid, u2.id, "no file changes here")
          yield* Effect.promise(() => $`git config core.excludesFile ${"~no-such-user-here/ignore"}`.cwd(dir).quiet())
          expect((yield* revert.revert({ sessionID: sid, messageID: u2.id })).revert?.snapshot).toBe("")
          yield* Effect.promise(() => $`git config --unset core.excludesFile`.cwd(dir).quiet())

          const result = yield* revert.revert({ sessionID: sid, messageID: u1 })

          expect(yield* read(file)).toBe("a0")
          expect(result.revert?.snapshot).toMatch(/^[0-9a-f]{40}$/)
          yield* revert.unrevert({ sessionID: sid })
          expect(yield* read(file)).toBe("a1")
        }),
      { git: true },
    ),
  )

  it.live(
    "the undo of a turn that made git ignore a file sends its content nowhere",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          yield* write(path.join(dir, ".env"), "SECRET\n")
          const sid = (yield* session.create({})).id
          const u = yield* fileTurns(dir, sid)(".gitignore", ".env\n")
          const sent: string[] = []
          const off = yield* events.listen((event) => Effect.sync(() => void sent.push(JSON.stringify([event.type, event.data]))))
          yield* Effect.addFinalizer(() => off)

          const { revert: undone } = yield* revert.revert({ sessionID: sid, messageID: u })

          expect(existsSync(path.join(dir, ".gitignore"))).toBe(false)
          expect(undone?.diff).toContain("diff --git a/.env b/.env")
          expect(sent.some((item) => item.startsWith(`["${Session.Event.Diff.type}"`))).toBe(true)
          expect(sent.filter((item) => item.includes("SECRET"))).toEqual([])
          expect(yield* read(path.join(dir, ".env"))).toBe("SECRET\n")
        }),
      { git: true },
    ),
  )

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
            expect(error).toBeInstanceOf(SessionRevert.UndoRefused)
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
    "a revert changes no file when the current files cannot be snapshotted",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service
          const file = path.join(dir, "a.txt")
          yield* write(file, "a0")
          const sid = (yield* session.create({})).id
          const u = yield* user(sid)
          yield* text(sid, u.id, "edit a.txt")
          const a = yield* assistant(sid, u.id, dir)
          yield* fileStep(a, file, { next: "a1" })
          // git cannot expand this path, so the snapshot fails before it reads any file.
          yield* Effect.promise(() => $`git config core.excludesFile ${"~no-such-user-here/ignore"}`.cwd(dir).quiet())
          expect(yield* snapshot.track()).toBe("")

          const error = yield* Effect.flip(revert.revert({ sessionID: sid, messageID: u.id }))

          expect(error).toBeInstanceOf(SessionRevert.UndoRefused)
          expect(yield* read(file)).toBe("a1")
          expect((yield* session.get(sid)).revert).toBeUndefined()
        }),
      { git: true },
    ),
  )

  for (const made of ["before the session", "between two steps"])
    it.live(
      `a revert keeps a file made ${made} that one step's .gitignore hid and a later one showed again`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const kept = path.join(dir, "build.ts")
            const early = made === "before the session"
            if (early) yield* write(kept, "THE USER'S")
            const sid = (yield* session.create({})).id
            const u = yield* user(sid)
            yield* text(sid, u.id, "tidy up")
            const a = yield* assistant(sid, u.id, dir)
            yield* fileStep(a, path.join(dir, "first.txt"), { next: "NEW" })
            if (!early) yield* write(kept, "THE USER'S")
            yield* fileStep(a, path.join(dir, ".gitignore"), { next: "build*\n" })
            yield* fileStep(a, path.join(dir, ".gitignore"), { next: "build/\n" })
            yield* fileStep(a, path.join(dir, "last.txt"), { next: "NEW" })

            yield* revert.revert({ sessionID: sid, messageID: u.id })

            expect(existsSync(kept)).toBe(true)
            expect(yield* read(kept)).toBe("THE USER'S")
            for (const name of ["first.txt", ".gitignore", "last.txt"]) expect(existsSync(path.join(dir, name))).toBe(false)
          }),
        { git: true },
      ),
    )

  for (const hiding of [
    { by: ".gitignore", file: ".gitignore", rules: "*\n!src/\n" },
    { by: ".git/info/exclude", file: path.join(".git", "info", "exclude"), rules: "notes.txt\nsrc/\n" },
  ])
    it.live(
      `a revert keeps the files that a step without a patch hid by ${hiding.by}`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const bridge = yield* EventV2Bridge.Service
            const errors: string[] = []
            const off = yield* bridge.listen((event) => {
              if (event.type !== Session.Event.Error.type) return Effect.void
              const data = event.data as typeof Session.Event.Error.data.Type
              if (data.error?.name === "UnknownError") errors.push(String(data.error.data.message))
              return Effect.void
            })
            yield* Effect.addFinalizer(() => off)
            yield* write(path.join(dir, ".gitignore"), "build/\n")
            yield* write(path.join(dir, "notes.txt"), "THE USER'S")
            yield* Effect.promise(() => fs.mkdir(path.join(dir, "src")))
            yield* write(path.join(dir, "src", "a.ts"), "THE USER'S")
            const sid = (yield* session.create({})).id
            const u = yield* user(sid)
            yield* text(sid, u.id, "tidy up")
            const a = yield* assistant(sid, u.id, dir)
            yield* fileStep(a, path.join(dir, hiding.file), { next: hiding.rules })
            const patches = () =>
              session
                .messages({ sessionID: sid })
                .pipe(Effect.map((all) => all.flatMap((msg) => msg.parts.filter((part) => part.type === "patch"))))
            expect(yield* patches()).toEqual([])
            yield* fileStep(a, path.join(dir, hiding.file), { next: "dist/\n" })
            expect((yield* patches()).flatMap((part) => part.files)).toContain(path.join(dir, "src", "a.ts"))
            yield* fileStep(a, path.join(dir, "new.txt"), { next: "NEW" })

            yield* revert.revert({ sessionID: sid, messageID: u.id })

            for (const name of ["notes.txt", "src/a.ts"]) {
              expect(existsSync(path.join(dir, name))).toBe(true)
              expect(yield* read(path.join(dir, name))).toBe("THE USER'S")
            }
            expect(existsSync(path.join(dir, ".gitignore"))).toBe(true)
            expect(errors.join("\n")).toContain("notes.txt, src/a.ts")
          }),
        { git: true },
      ),
    )

  for (const cut of ["inside", "after"])
    it.live(
      `a revert from ${cut} a step compares created files with the snapshot of the first step it reverts`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const exclude = path.join(dir, ".git", "info", "exclude")
            const sid = (yield* session.create({})).id
            const u = yield* user(sid)
            yield* text(sid, u.id, "make two files")
            const a = yield* assistant(sid, u.id, dir)
            const inside = yield* fileStep(a, path.join(dir, "one.txt"), { next: "ONE" })
            const after = (yield* session.messages({ sessionID: sid }))
              .flatMap((msg) => msg.parts)
              .findLast((part) => part.type === "patch")!.id
            yield* fileStep(a, exclude, { next: "one.txt\n" })
            yield* fileStep(a, exclude, { next: "dist/\n" })
            yield* fileStep(a, path.join(dir, "two.txt"), { next: "TWO" })

            yield* revert.revert({ sessionID: sid, messageID: a.id, partID: cut === "inside" ? inside : after })

            // A reverted step made one.txt only when the cut is inside that step.
            expect(existsSync(path.join(dir, "one.txt"))).toBe(cut === "after")
            expect(existsSync(path.join(dir, "two.txt"))).toBe(false)
          }),
        { git: true },
      ),
    )

  it.live(
    "a revert keeps created files when its first step has no snapshot",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          yield* write(path.join(dir, "notes.txt"), "THE USER'S")
          const sid = (yield* session.create({})).id
          const u = yield* user(sid)
          yield* text(sid, u.id, "tidy up")
          const a = yield* assistant(sid, u.id, dir)
          yield* session.updatePart({ id: PartID.ascending(), messageID: a.id, sessionID: sid, type: "step-start" })
          yield* write(path.join(dir, ".gitignore"), "*\n")
          yield* fileStep(a, path.join(dir, ".gitignore"), { next: "dist/\n" })

          yield* revert.revert({ sessionID: sid, messageID: u.id })

          expect(existsSync(path.join(dir, "notes.txt"))).toBe(true)
        }),
      { git: true },
    ),
  )

  // Files that were there before the session, hidden before the reverted part and shown again within it.
  const userFiles = Effect.fn("test.userFiles")(function* (dir: string) {
    yield* write(path.join(dir, ".gitignore"), "build/\n")
    yield* write(path.join(dir, "notes.txt"), "THE USER'S")
    yield* Effect.promise(() => fs.mkdir(path.join(dir, "src")))
    yield* write(path.join(dir, "src", "a.ts"), "THE USER'S")
  })
  const expectUserFiles = Effect.fn("test.expectUserFiles")(function* (dir: string) {
    for (const name of ["notes.txt", "src/a.ts"]) {
      expect(existsSync(path.join(dir, name))).toBe(true)
      expect(yield* read(path.join(dir, name))).toBe("THE USER'S")
    }
  })
  // A later edit renews the change time, which would protect these files by itself.
  const touchUserFiles = Effect.fn("test.touchUserFiles")(function* (dir: string) {
    for (const name of ["notes.txt", "src/a.ts"])
      if (existsSync(path.join(dir, name))) yield* Effect.promise(() => fs.chmod(path.join(dir, name), 0o600))
  })
  const prompt = Effect.fn("test.prompt")(function* (sid: SessionID, dir: string) {
    const u = yield* user(sid)
    yield* text(sid, u.id, "go on")
    return { u, a: yield* assistant(sid, u.id, dir) }
  })

  for (const [name, hide, show] of [
    ["* and !src/ in .gitignore, then repaired", [".gitignore", "*\n!src/\n"], [".gitignore", "dist/\n"]],
    ["* in .gitignore, then repaired", [".gitignore", "*\n"], [".gitignore", "dist/\n"]],
    ["* in .gitignore, then deleted", [".gitignore", "*\n"], undefined],
    [".git/info/exclude, then repaired", [".git/info/exclude", "notes.txt\nsrc/\n"], [".git/info/exclude", "dist/\n"]],
  ] as const)
    it.live(
      `a revert of only the second prompt keeps files that the first one hid: ${name}`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            yield* userFiles(dir)
            const sid = (yield* session.create({})).id
            const one = yield* prompt(sid, dir)
            yield* fileStep(one.a, path.join(dir, hide[0]), { next: hide[1] })
            const two = yield* prompt(sid, dir)
            // Without a rule to write, the step deletes the file before its patch is taken.
            if (show) yield* fileStep(two.a, path.join(dir, show[0]), { next: show[1] })
            if (!show)
              yield* fileStep(two.a, path.join(dir, "new.txt"), { next: "NEW", also: () => fs.rm(path.join(dir, ".gitignore")) })

            yield* touchUserFiles(dir)
            yield* revert.revert({ sessionID: sid, messageID: two.u.id })

            yield* expectUserFiles(dir)
          }),
        { git: true },
      ),
    )

  for (const [name, file, broken] of [
    [".gitignore", ".gitignore", "*\n"],
    [".git/info/exclude", ".git/info/exclude", "notes.txt\nsrc/\n"],
  ] as const)
    it.live(
      `a revert keeps a file that an earlier prompt only changed, hidden by hand since through ${name}`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            yield* userFiles(dir)
            const sid = (yield* session.create({})).id
            const one = yield* prompt(sid, dir)
            // Its patch lists the file, as it would for a deletion.
            yield* fileStep(one.a, path.join(dir, "notes.txt"), { next: "CHANGED" })
            yield* write(path.join(dir, file), broken)
            const two = yield* prompt(sid, dir)
            yield* fileStep(two.a, path.join(dir, file), { next: "dist/\n" })

            yield* touchUserFiles(dir)
            yield* revert.revert({ sessionID: sid, messageID: two.u.id })

            expect(existsSync(path.join(dir, "notes.txt"))).toBe(true)
            expect(yield* read(path.join(dir, "notes.txt"))).toBe("CHANGED")
            expect(existsSync(path.join(dir, "src", "a.ts"))).toBe(true)
          }),
        { git: true },
      ),
    )

  it.live(
    "a revert deletes a file that an earlier prompt deleted and the reverted one made again",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          yield* userFiles(dir)
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "one.txt"), { next: "ONE", also: () => fs.rm(path.join(dir, "notes.txt")) })
          const two = yield* prompt(sid, dir)
          yield* fileStep(two.a, path.join(dir, "notes.txt"), { next: "AGAIN" })

          yield* touchUserFiles(dir)
          yield* revert.revert({ sessionID: sid, messageID: two.u.id })

          expect(existsSync(path.join(dir, "notes.txt"))).toBe(false)
          expect(existsSync(path.join(dir, "one.txt"))).toBe(true)
        }),
      { git: true },
    ),
  )

  for (const [rules, how] of [
    [undefined, "deletes a new file when older snapshots are gone and no ignore rule was hidden"],
    [".gitignore", "keeps a new file when older snapshots are gone and a .gitignore may have been hidden"],
    [".git/info/exclude", "keeps a new file when older snapshots are gone and the exclude file changed"],
  ] as const)
    it.live(
      `a revert ${how}`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            yield* write(path.join(dir, "mine.txt"), "THE USER'S")
            const sid = (yield* session.create({})).id
            const one = yield* prompt(sid, dir)
            // The cleanup removes snapshots after 7 days.
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: one.a.id,
              sessionID: sid,
              type: "step-start",
              snapshot: "1".repeat(40),
            })
            const two = yield* prompt(sid, dir)
            yield* fileStep(two.a, path.join(dir, "new.txt"), { next: "NEW" })
            if (rules) yield* fileStep(two.a, path.join(dir, rules), { next: "dist/\n" })

            yield* touchUserFiles(dir)
            yield* revert.revert({ sessionID: sid, messageID: two.u.id })

            expect(existsSync(path.join(dir, "new.txt"))).toBe(rules !== undefined)
            expect(existsSync(path.join(dir, "mine.txt"))).toBe(true)
          }),
        { git: true },
      ),
    )

  it.live(
    "a revert keeps a file older than the reverted part when nothing else tells",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const exclude = path.join(dir, ".git", "info", "exclude")
          yield* userFiles(dir)
          yield* write(exclude, "notes.txt\nsrc/\n")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, exclude, { next: "dist/\n" })
          yield* fileStep(one.a, path.join(dir, "new.txt"), { next: "NEW" })

          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          yield* expectUserFiles(dir)
          expect(existsSync(path.join(dir, "new.txt"))).toBe(false)
        }),
      { git: true },
    ),
  )

  it.live(
    "a revert keeps an older file in a folder where the reverted part added another",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const exclude = path.join(dir, ".git", "info", "exclude")
          yield* userFiles(dir)
          yield* write(path.join(dir, "src", ".env"), "THE USER'S")
          yield* write(exclude, ".env\n")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, exclude, { next: "dist/\n" })
          yield* fileStep(one.a, path.join(dir, "src", "new.txt"), { next: "NEW" })

          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          expect(existsSync(path.join(dir, "src", ".env"))).toBe(true)
          expect(existsSync(path.join(dir, "src", "new.txt"))).toBe(false)
        }),
      { git: true },
    ),
  )

  it.live(
    "a revert undoes the move of a folder whose files are older than the reverted part",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          yield* userFiles(dir)
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "new.txt"), {
            next: "NEW",
            also: () => fs.rename(path.join(dir, "src"), path.join(dir, "lib")),
          })

          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          yield* expectUserFiles(dir)
          expect(existsSync(path.join(dir, "lib", "a.ts"))).toBe(false)
        }),
      { git: true },
    ),
  )

  for (const start of ["after the step that hid them", "a second time", "after a redo"] as const)
    it.live(
      `a revert ${start} keeps files that were hidden before it`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            yield* userFiles(dir)
            const sid = (yield* session.create({})).id
            const one = yield* prompt(sid, dir)
            yield* fileStep(one.a, path.join(dir, ".gitignore"), { next: "*\n" })
            const cut = start === "after the step that hid them"
            const two = cut ? { u: one.u, a: yield* assistant(sid, one.u.id, dir) } : yield* prompt(sid, dir)
            yield* fileStep(two.a, path.join(dir, ".gitignore"), { next: "dist/\n" })
            const three = yield* prompt(sid, dir)
            yield* fileStep(three.a, path.join(dir, "three.txt"), { next: "THREE" })

            if (start === "a second time") yield* revert.revert({ sessionID: sid, messageID: three.u.id })
            if (start === "after a redo") {
              yield* revert.revert({ sessionID: sid, messageID: two.u.id })
              yield* revert.unrevert({ sessionID: sid })
            }
            yield* touchUserFiles(dir)
            yield* revert.revert({ sessionID: sid, ...(cut ? { messageID: two.a.id, exact: true } : { messageID: two.u.id }) })

            yield* expectUserFiles(dir)
          }),
        { git: true },
      ),
    )

  const commit = (repo: string) =>
    $`git init -q . && git add -A && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q -m first`
      .cwd(repo)
      .quiet()
  for (const [name, committed, edited] of [
    ["with a commit", true, false],
    ["with a commit, one file edited since", true, true],
    ["without a commit", false, false],
    ["without a commit, another file edited since", false, true],
  ] as const)
    it.live(
      `a revert of removing the .git of a nested repository ${name} keeps its files`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const app = path.join(dir, "app")
            const sid = (yield* session.create({})).id
            const one = yield* prompt(sid, dir)
            yield* fileStep(one.a, path.join(dir, "one.txt"), {
              next: "ONE",
              also: async () => {
                await fs.mkdir(path.join(app, "lib"), { recursive: true })
                await fs.writeFile(path.join(app, "a.ts"), "A")
                await fs.writeFile(path.join(app, "lib", "b.ts"), "B")
                await (committed ? commit(app) : $`git init -q .`.cwd(app).quiet())
              },
            })
            const two = yield* prompt(sid, dir)
            yield* fileStep(two.a, path.join(dir, "two.txt"), {
              next: "TWO",
              also: async () => {
                await fs.rm(path.join(app, ".git"), { recursive: true })
                if (edited) await fs.writeFile(path.join(app, "a.ts"), "EDITED")
              },
            })

            yield* revert.revert({ sessionID: sid, messageID: two.u.id })

            expect(existsSync(path.join(app, "lib", "b.ts"))).toBe(true)
            expect(existsSync(path.join(app, "a.ts"))).toBe(true)
            expect(yield* read(path.join(app, "a.ts"))).toBe(edited ? "EDITED" : "A")
            expect(existsSync(path.join(dir, "two.txt"))).toBe(false)
          }),
        { git: true },
      ),
    )

  it.live(
    "a revert of turning a submodule into plain files keeps them, the person's edits included",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const source = `${dir}-source`
          yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(source, { recursive: true, force: true })))
          yield* Effect.promise(async () => {
            await fs.mkdir(source)
            await fs.writeFile(path.join(source, "a.ts"), "A")
            await commit(source)
            await $`git -c protocol.file.allow=always submodule add -q ${source} app`.cwd(dir).quiet()
          })
          const file = path.join(dir, "app", "a.ts")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* write(file, "THE USER'S")
          yield* fileStep(one.a, path.join(dir, "one.txt"), {
            next: "ONE",
            also: () => fs.rm(path.join(dir, "app", ".git")),
          })

          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          expect(existsSync(file)).toBe(true)
          expect(yield* read(file)).toBe("THE USER'S")
          expect(existsSync(path.join(dir, "one.txt"))).toBe(false)
        }),
      { git: true },
    ),
  )

  it.live(
    "a revert deletes a repository that the reverted prompt made and turned into plain files",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const app = path.join(dir, "app")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "one.txt"), {
            next: "ONE",
            also: async () => {
              await fs.mkdir(app)
              await fs.writeFile(path.join(app, "a.ts"), "A")
              await commit(app)
            },
          })
          yield* fileStep(one.a, path.join(dir, "two.txt"), {
            next: "TWO",
            also: () => fs.rm(path.join(app, ".git"), { recursive: true }),
          })

          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          for (const name of ["one.txt", "two.txt", "app/a.ts"]) expect(existsSync(path.join(dir, name))).toBe(false)
        }),
      { git: true },
    ),
  )

  it.live(
    "a revert keeps files the project's git index lists when no snapshot from before they were hidden exists",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          yield* userFiles(dir)
          yield* Effect.promise(() => $`git add .gitignore notes.txt src/a.ts`.cwd(dir).quiet())
          // Another session hid them.
          yield* write(path.join(dir, ".gitignore"), "*\n")
          yield* write(path.join(dir, "mine.txt"), "THE USER'S")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, ".gitignore"), { next: "dist/\n" })

          yield* touchUserFiles(dir)
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          yield* expectUserFiles(dir)
        }),
      { git: true },
    ),
  )

  for (const before of ["a snapshot", "no snapshot"])
    it.live(
      `a revert keeps files hidden by a command outside any step, with ${before} from before it`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const exclude = path.join(dir, ".git", "info", "exclude")
            yield* userFiles(dir)
            const sid = (yield* session.create({})).id
            if (before === "a snapshot") {
              const zero = yield* prompt(sid, dir)
              yield* fileStep(zero.a, path.join(dir, "zero.txt"), { next: "ZERO" })
            }
            const one = yield* prompt(sid, dir)
            // A subagent command stores only its tool part.
            yield* tool(sid, one.a.id)
            yield* write(exclude, "notes.txt\nsrc/\n")
            const next = yield* assistant(sid, one.u.id, dir)
            yield* fileStep(next, exclude, { next: "dist/\n" })
            yield* fileStep(next, path.join(dir, "new.txt"), { next: "NEW" })

            yield* touchUserFiles(dir)
            yield* revert.revert({ sessionID: sid, messageID: one.u.id })

            yield* expectUserFiles(dir)
            expect(existsSync(path.join(dir, "new.txt"))).toBe(before === "no snapshot")
          }),
        { git: true },
      ),
    )

  for (const place of ["before the reverted part", "first in it", "later in it", "cut inside it"] as const)
    it.live(
      `a revert keeps files hidden by a step without a snapshot, ${place}`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const exclude = path.join(dir, ".git", "info", "exclude")
            // As with snapshots switched off for a while.
            const hide = Effect.fnUntraced(function* (a: SessionV1.Assistant) {
              const owner = { messageID: a.id, sessionID: a.sessionID }
              yield* session.updatePart({ ...owner, id: PartID.ascending(), type: "step-start" })
              yield* write(exclude, "notes.txt\nsrc/\n")
              const ran = yield* tool(a.sessionID, a.id)
              yield* session.updatePart({
                ...owner,
                id: PartID.ascending(),
                type: "step-finish",
                reason: "stop",
                cost: 0,
                tokens,
              })
              return ran.id
            })
            const sid = (yield* session.create({})).id
            const one = yield* prompt(sid, dir)
            if (place === "later in it") yield* fileStep(one.a, path.join(dir, "one.txt"), { next: "ONE" })
            yield* userFiles(dir)
            const hidden = yield* hide(one.a)
            const two = place === "before the reverted part" ? yield* prompt(sid, dir) : one
            yield* fileStep(two.a, exclude, { next: "dist/\n" })

            yield* touchUserFiles(dir)
            const cut = place === "cut inside it" ? { messageID: one.a.id, partID: hidden } : { messageID: two.u.id }
            yield* revert.revert({ sessionID: sid, ...cut })

            yield* expectUserFiles(dir)
            expect(existsSync(path.join(dir, "one.txt"))).toBe(false)
          }),
        { git: true },
      ),
    )

  it.live(
    "a revert ignores a step that stopped before it had a snapshot or ran a tool",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "one.txt"), { next: "ONE" })
          yield* session.updatePart({ id: PartID.ascending(), messageID: one.a.id, sessionID: sid, type: "step-start" })
          const next = yield* assistant(sid, one.u.id, dir)
          yield* fileStep(next, path.join(dir, "two.txt"), { next: "TWO" })

          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          for (const name of ["one.txt", "two.txt"]) expect(existsSync(path.join(dir, name))).toBe(false)
        }),
      { git: true },
    ),
  )

  it.live(
    "a revert keeps a file made between steps that a later step hid without a patch",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const exclude = path.join(dir, ".git", "info", "exclude")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "one.txt"), { next: "ONE" })
          yield* write(path.join(dir, "notes.txt"), "THE USER'S")
          yield* fileStep(one.a, exclude, { next: "notes.txt\n" })
          yield* fileStep(one.a, exclude, { next: "dist/\n" })

          yield* touchUserFiles(dir)
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          expect(existsSync(path.join(dir, "notes.txt"))).toBe(true)
          expect(existsSync(path.join(dir, "one.txt"))).toBe(false)
        }),
      { git: true },
    ),
  )

  it.live(
    "a revert of a later prompt still deletes what that prompt made, a new .gitignore included",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          yield* write(path.join(dir, "notes.txt"), "THE USER'S")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "one.txt"), { next: "ONE" })
          const two = yield* prompt(sid, dir)
          yield* fileStep(two.a, path.join(dir, "two.txt"), { next: "TWO" })
          yield* fileStep(two.a, path.join(dir, ".gitignore"), { next: "dist/\n" })

          yield* touchUserFiles(dir)
          yield* revert.revert({ sessionID: sid, messageID: two.u.id })

          for (const name of ["two.txt", ".gitignore"]) expect(existsSync(path.join(dir, name))).toBe(false)
          for (const name of ["notes.txt", "one.txt"]) expect(existsSync(path.join(dir, name))).toBe(true)
        }),
      { git: true },
    ),
  )

  it.live(
    "files that a revert removed come back byte for byte after the next prompt and every cleanup",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          const notices: string[] = []
          const off = yield* events.listen((evt) => {
            if (evt.type === "tui.toast.show") notices.push((evt.data as { message: string }).message)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)
          const outside = `${dir}-outside`
          yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(outside, { recursive: true, force: true })))
          const files = {
            "report.csv": { content: "a;b\r\n1;2\n", mode: 0o644 },
            "run.sh": { content: "#!/bin/sh\n", mode: 0o755 },
            "secret key.pem": { content: "KEY", mode: 0o600 },
            "Maße für Größe.txt": { content: Buffer.from([0, 255, 10, 13, 10]), mode: 0o640 },
            // Attributes make git store something else for these two.
            "win.crlf": { content: "one\ntwo\r\n", mode: 0o644 },
            "big.lfs": { content: "THE REAL CONTENT", mode: 0o644 },
          }
          yield* write(path.join(dir, ".gitattributes"), "*.crlf text eol=crlf\n*.lfs filter=pointer\n")
          yield* Effect.promise(async () => {
            await $`git config filter.pointer.clean ${"echo pointer"}`.cwd(dir).quiet()
            await fs.mkdir(outside)
            for (const [name, file] of Object.entries(files)) {
              await fs.writeFile(path.join(outside, name), file.content)
              await fs.chmod(path.join(outside, name), file.mode)
              await fs.utimes(path.join(outside, name), 1_600_000_000, 1_600_000_000)
            }
            await fs.symlink("no/such place", path.join(outside, "link"))
          })
          const sid = (yield* session.create({ title: "Move the report" })).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "new.txt"), {
            next: "NEW",
            also: async () => {
              await fs.rename(outside, path.join(dir, "docs"))
              await fs.mkdir(outside)
              // Single files, moved like with mv. Their change time is new.
              for (const name of [...Object.keys(files), "link"]) {
                await fs.rename(path.join(dir, "docs", name), path.join(dir, name))
              }
              await fs.rmdir(path.join(dir, "docs"))
              // Its content is then in the project's git, which drops it again.
              await $`git add report.csv && git rm -q --cached report.csv`.cwd(dir).quiet()
            },
          })

          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          for (const name of [...Object.keys(files), "link", "new.txt"]) {
            expect(yield* Effect.promise(() => fs.readlink(path.join(dir, name)).catch(() => ""))).toBe("")
            expect(existsSync(path.join(dir, name))).toBe(false)
          }
          // The next prompt makes the revert final.
          yield* revert.apply({ sessionID: sid })
          const root = path.join(Global.Path.data, "snapshot")
          const store = (yield* Effect.promise(() => fs.readdir(root)))
            .map((project) => path.join(root, project, Hash.fast(dir)))
            .find((candidate) => existsSync(candidate))!
          yield* Effect.promise(() => $`git gc --quiet --prune=now`.cwd(dir).quiet())
          yield* Effect.promise(() => $`git --git-dir ${store} gc --quiet --prune=now`.quiet())

          const undo = (yield* Effect.promise(() => listRemoved())).find((item) => item.session?.id === sid)!
          expect(undo.session?.title).toBe("Move the report")
          expect(notices).toEqual([`Undo removed 8 files. For 30 days, get the content back with: opencode recover ${undo.id}`])
          const result = yield* Effect.promise(() => recoverRemoved(undo, undo.files))
          expect(result.map((item) => item.result)).toEqual(Array(8).fill("restored"))
          for (const [name, file] of Object.entries(files)) {
            const target = path.join(dir, name)
            expect(yield* Effect.promise(() => fs.readFile(target))).toEqual(Buffer.from(file.content))
            const stat = yield* Effect.promise(() => fs.stat(target))
            expect(stat.mtimeMs).toBe(1_600_000_000_000)
            if (process.platform !== "win32") expect(stat.mode & 0o7777).toBe(file.mode)
          }
          expect(yield* Effect.promise(() => fs.readlink(path.join(dir, "link")))).toBe("no/such place")
        }),
      { git: true },
    ),
  )

  it.live(
    "a revert that keeps one file and removes another tells both in one message",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          const messages: string[] = []
          const off = yield* events.listen((evt) => {
            const data = evt.data as { message?: string; error?: { data: { message: string } } }
            if (evt.type === "tui.toast.show") messages.push(data.message!)
            if (evt.type === Session.Event.Error.type) messages.push(data.error!.data.message)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)
          yield* write(path.join(dir, "old.txt"), "THE USER'S")
          yield* write(path.join(dir, ".git", "info", "exclude"), "old.txt\n")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "new.txt"), {
            next: "NEW",
            also: () => fs.writeFile(path.join(dir, ".git", "info", "exclude"), ""),
          })

          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          const undo = (yield* Effect.promise(() => listRemoved())).find((item) => item.session?.id === sid)!
          expect(messages).toEqual([
            "Revert kept 1 file as is because it is older than the undone steps: old.txt\n" +
              `Undo removed 1 file. For 30 days, get the content back with: opencode recover ${undo.id}`,
          ])
        }),
      { git: true },
    ),
  )

  it.live(
    "two reverts in a row each keep the files they removed",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "one.txt"), { next: "ONE" })
          const two = yield* prompt(sid, dir)
          yield* fileStep(two.a, path.join(dir, "two.txt"), { next: "TWO" })

          yield* revert.revert({ sessionID: sid, messageID: two.u.id })
          // The second revert first puts back what the first one removed, without this change.
          yield* write(path.join(dir, "two.txt"), "THE USER'S")
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })

          const undos = (yield* Effect.promise(() => listRemoved())).filter((item) => item.session?.id === sid)
          expect(undos.map((undo) => undo.files.map((file) => file.path).toSorted())).toEqual([
            // The person's version and the session's.
            ["one.txt", "two.txt", "two.txt"],
            ["two.txt"],
          ])
          expect((yield* Effect.promise(() => recoverRemoved(undos[1]!, undos[1]!.files))).map((x) => x.result)).toEqual(["restored"])
          expect(yield* read(path.join(dir, "two.txt"))).toBe("TWO")
        }),
      { git: true },
    ),
  )

  const notFinished =
    "The redo is not finished, so the undo stays open. Redo again to bring back the rest. A new prompt deletes the undone messages for good."
  const undosOf = (sid: SessionID) =>
    Effect.promise(async () => (await listRemoved()).filter((item) => item.session?.id === sid))
  const recoverAll = (undo: Undo) => Effect.promise(() => recoverRemoved(undo, undo.files))

  for (const next of ["a second revert", "a redo"] as const)
    it.live(
      `edits made after a revert are saved before ${next} overwrites them`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const at = (name: string) => path.join(dir, name)
            yield* write(at("main.ts"), "0")
            yield* write(at("other.ts"), "0")
            const sid = (yield* session.create({})).id
            const one = yield* prompt(sid, dir)
            yield* fileStep(one.a, at("main.ts"), { next: "1", also: () => fs.writeFile(at("other.ts"), "1") })
            const two = yield* prompt(sid, dir)
            yield* fileStep(two.a, at("main.ts"), {
              next: "2",
              also: async () => {
                await fs.writeFile(at("other.ts"), "2")
                await fs.writeFile(at("notes.md"), "THE SESSION'S")
                await fs.writeFile(at("data"), "A FILE")
              },
            })
            yield* revert.revert({ sessionID: sid, messageID: two.u.id })
            const [first] = yield* undosOf(sid)

            yield* write(at("main.ts"), "THE USER'S")
            yield* write(at("notes.md"), "THE USER'S")
            yield* Effect.promise(async () => {
              await fs.mkdir(at("data/deep"), { recursive: true })
              await fs.writeFile(at("data/deep/x.txt"), "THE USER'S")
            })
            if (next === "a redo") yield* revert.unrevert({ sessionID: sid })
            else yield* revert.revert({ sessionID: sid, messageID: one.u.id })

            expect(yield* read(at("main.ts"))).toBe(next === "a redo" ? "2" : "0")
            const undo = (yield* undosOf(sid)).find((item) => item.id !== first!.id)!
            const mine = undo.files.filter((file) => file.kind === "overwritten").map((file) => file.path)
            // What the first revert itself wrote, like other.ts, is no edit.
            expect(mine).toEqual(["data/deep/x.txt", "main.ts", "notes.md"])
            yield* Effect.promise(() => fs.rm(at("data"), { force: true }))
            yield* recoverAll(undo)
            const contents = yield* Effect.promise(async () => {
              const names = (await fs.readdir(dir)).filter((name) => /^(main|notes)/.test(name))
              return Promise.all(names.map((name) => fs.readFile(at(name), "utf8")))
            })
            expect(contents.filter((text) => text === "THE USER'S")).toHaveLength(2)
            expect(yield* read(at("data/deep/x.txt"))).toBe("THE USER'S")
          }),
        { git: true },
      ),
    )

  const storeOf = (dir: string) =>
    Effect.promise(async () => {
      const root = path.join(Global.Path.data, "snapshot")
      const stores = (await fs.readdir(root)).map((project) => path.join(root, project, Hash.fast(dir)))
      return stores.find((store) => existsSync(store))!
    })
  /** Filters for *.nb, as from the user's own git configuration, which the snapshot store reads too. */
  const notebookFilter = Effect.fnUntraced(function* (dir: string, clean: string, smudge: string) {
    yield* write(path.join(dir, ".gitattributes"), "*.nb filter=notebook\n")
    yield* (yield* Snapshot.Service).track()
    const store = yield* storeOf(dir)
    yield* Effect.promise(async () => {
      await $`git --git-dir ${store} config filter.notebook.clean ${clean}`.quiet()
      await $`git --git-dir ${store} config filter.notebook.smudge ${smudge}`.quiet()
    })
  })

  it.live(
    "a redo saves an edit that git's filters leave out of a file",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const file = path.join(dir, "a.nb")
          yield* notebookFilter(dir, "sed /^out:/d", "cat")
          yield* write(file, "code 1\n")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, file, { next: "code 2\n" })
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          const [first] = yield* undosOf(sid)
          yield* write(file, "code 1\nout: THE USER'S\n")

          yield* revert.unrevert({ sessionID: sid })

          expect(yield* read(file)).toBe("code 2\n")
          const undo = (yield* undosOf(sid)).find((item) => item.id !== first!.id)
          expect(undo?.files.map((item) => [item.path, item.kind])).toEqual([["a.nb", "overwritten"]])
          yield* recoverAll(undo!)
          expect(yield* read(path.join(dir, "a.recovered.nb"))).toBe("code 1\nout: THE USER'S\n")
        }),
      { git: true },
    ),
  )

  it.live(
    "a redo takes no file for edited that git's filters wrote differently than it is stored",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const file = path.join(dir, "a.nb")
          yield* notebookFilter(dir, "tr A-Z a-z", "tr a-z A-Z")
          yield* write(file, "ONE\n")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, file, { next: "TWO\n" })
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          expect(yield* read(file)).toBe("ONE\n")

          yield* revert.unrevert({ sessionID: sid })

          expect(yield* read(file)).toBe("TWO\n")
          expect(yield* undosOf(sid)).toHaveLength(1)
        }),
      { git: true },
    ),
  )

  it.live(
    "a redo keeps edits that cannot be saved and tells",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          const errors: string[] = []
          const off = yield* events.listen((evt) => {
            if (evt.type === Session.Event.Error.type)
              errors.push((evt.data as { error: { data: { message: string } } }).error.data.message)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)
          const at = (name: string) => path.join(dir, name)
          yield* write(at("main.ts"), "0")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, at("main.ts"), { next: "1", also: () => fs.writeFile(at("new.ts"), "NEW") })
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          yield* write(at("main.ts"), "THE USER'S")
          const store = path.join(Global.Path.data, "undo")
          const aside = `${store}-aside`
          yield* Effect.promise(async () => {
            await fs.rename(store, aside)
            await fs.writeFile(store, "in the way")
          })

          yield* revert.unrevert({ sessionID: sid }).pipe(
            Effect.ensuring(
              Effect.promise(async () => {
                await fs.rm(store)
                await fs.rename(aside, store)
              }),
            ),
          )

          expect(yield* read(at("main.ts"))).toBe("THE USER'S")
          expect(yield* read(at("new.ts"))).toBe("NEW")
          expect(errors).toEqual([
            `Redo kept 1 file as is because a copy to bring it back later could not be made: main.ts\n${notFinished}`,
          ])
          expect((yield* session.get(sid)).revert?.messageID).toBe(one.u.id)

          yield* revert.unrevert({ sessionID: sid })
          expect(yield* read(at("main.ts"))).toBe("1")
          expect((yield* session.get(sid)).revert).toBeUndefined()
          expect(errors).toHaveLength(1)
        }),
      { git: true },
    ),
  )

  it.live(
    "a redo that git refuses says so, and the undo stays open until one works",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          const errors: string[] = []
          const off = yield* events.listen((evt) => {
            if (evt.type === Session.Event.Error.type)
              errors.push((evt.data as { error: { data: { message: string } } }).error.data.message)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)
          const file = path.join(dir, "main.ts")
          yield* write(file, "0")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, file, { next: "1" })
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          const lock = path.join(yield* storeOf(dir), "index.lock")
          yield* write(lock, "")
          const updated: unknown[] = []
          const offUpdated = yield* events.listen((evt) => {
            if (evt.type === Session.Event.Updated.type) updated.push(evt.data)
            return Effect.void
          })

          const refused = yield* revert.unrevert({ sessionID: sid }).pipe(
            Effect.ensuring(Effect.promise(() => fs.rm(lock))),
          )
          yield* offUpdated

          expect(refused.revert?.messageID).toBe(one.u.id)
          expect(errors).toEqual([notFinished])
          // A client that already shows the undo as gone puts it back.
          expect(updated).toHaveLength(1)
          expect(yield* read(file)).toBe("0")

          expect((yield* revert.unrevert({ sessionID: sid })).revert).toBeUndefined()
          expect(yield* read(file)).toBe("1")
          expect(errors).toHaveLength(1)
        }),
      { git: true },
    ),
  )

  const readOnlyFolders = process.platform === "win32" || process.getuid?.() === 0 ? it.live.skip : it.live
  readOnlyFolders(
    "a redo that cannot write one file brings back the others, names it, and the next one finishes",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          const errors: string[] = []
          const off = yield* events.listen((evt) => {
            if (evt.type === Session.Event.Error.type)
              errors.push((evt.data as { error: { data: { message: string } } }).error.data.message)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)
          const at = (name: string) => path.join(dir, name)
          yield* Effect.promise(() => fs.mkdir(at("locked")))
          yield* write(at("locked/old.ts"), "OLD")
          yield* write(at("main.ts"), "0")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, at("main.ts"), { next: "1", also: () => fs.writeFile(at("locked/new.ts"), "NEW") })
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          yield* Effect.promise(() => fs.chmod(at("locked"), 0o555))

          const partial = yield* revert.unrevert({ sessionID: sid }).pipe(
            Effect.ensuring(Effect.promise(() => fs.chmod(at("locked"), 0o755))),
          )

          expect(partial.revert?.messageID).toBe(one.u.id)
          expect(yield* read(at("main.ts"))).toBe("1")
          expect(errors).toEqual([`Redo kept 1 file as is because the change failed: locked/new.ts\n${notFinished}`])

          expect((yield* revert.unrevert({ sessionID: sid })).revert).toBeUndefined()
          expect(yield* read(at("locked/new.ts"))).toBe("NEW")
          expect(errors).toHaveLength(1)
        }),
      { git: true },
    ),
  )

  it.live(
    "a redo whose snapshot is gone says so and brings back the messages",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          const errors: string[] = []
          const off = yield* events.listen((evt) => {
            if (evt.type === Session.Event.Error.type)
              errors.push((evt.data as { error: { data: { message: string } } }).error.data.message)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)
          const file = path.join(dir, "main.ts")
          yield* write(file, "0")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, file, { next: "1" })
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          const store = yield* storeOf(dir)
          // As after 7 days: no index, tree or commit names the snapshot.
          yield* Effect.promise(async () => {
            await fs.rm(path.join(store, "index"))
            await $`git --git-dir ${store} gc --quiet --prune=now`.quiet()
          })

          expect((yield* revert.unrevert({ sessionID: sid })).revert).toBeUndefined()

          expect(errors).toEqual([
            "The files were not brought back, because the snapshot from before the undo is gone. Only the messages came back.",
          ])
          expect(yield* read(file)).toBe("0")
        }),
      { git: true },
    ),
  )

  const lineBreak = "line\nbreak.ts"
  for (const [gone, other] of [
    ["main.ts", "other.ts"],
    ...(process.platform === "win32" ? [] : [["main.ts", lineBreak] as const, [lineBreak, "main.ts"] as const]),
  ] as const)
    it.live(
      `a redo keeps ${JSON.stringify(gone)}, whose earlier content is gone, and brings back ${JSON.stringify(other)}`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const events = yield* EventV2Bridge.Service
            const errors: string[] = []
            const off = yield* events.listen((evt) => {
              if (evt.type === Session.Event.Error.type)
                errors.push((evt.data as { error: { data: { message: string } } }).error.data.message)
              return Effect.void
            })
            yield* Effect.addFinalizer(() => off)
            const at = (name: string) => path.join(dir, name)
            yield* write(at(gone), "0")
            yield* write(at(other), "0")
            const sid = (yield* session.create({})).id
            const one = yield* prompt(sid, dir)
            yield* fileStep(one.a, at(gone), { next: "1", also: () => fs.writeFile(at(other), "2") })
            yield* revert.revert({ sessionID: sid, messageID: one.u.id })
            const store = yield* storeOf(dir)
            yield* Effect.promise(async () => {
              const { snapshot } = (await Effect.runPromise(session.get(sid))).revert!
              const id = (await $`git --git-dir ${store} rev-parse ${`${snapshot}:${gone}`}`.quiet().text()).trim()
              await fs.rm(path.join(store, "objects", id.slice(0, 2), id.slice(2)))
            })

            expect((yield* revert.unrevert({ sessionID: sid })).revert).toBeUndefined()

            expect(yield* read(at(gone))).toBe("0")
            expect(yield* read(at(other))).toBe("2")
            expect(errors).toEqual([
              `Redo kept 1 file as is because the snapshot store no longer has the earlier version: ${gone}`,
            ])
          }),
        { git: true },
      ),
    )

  for (const next of ["a redo", "a second revert"] as const)
    it.live(
      `${next} after a revert to the middle of a message takes what the revert wrote for no edit`,
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const file = path.join(dir, "main.ts")
            yield* write(file, "0")
            const sid = (yield* session.create({})).id
            const one = yield* prompt(sid, dir)
            yield* fileStep(one.a, file, { next: "1" })
            const middle = yield* text(sid, one.a.id, "and now")
            yield* fileStep(one.a, file, { next: "2" })

            yield* revert.revert({ sessionID: sid, messageID: one.a.id, partID: middle.id })
            expect(yield* read(file)).toBe("1")
            if (next === "a redo") yield* revert.unrevert({ sessionID: sid })
            else yield* revert.revert({ sessionID: sid, messageID: one.u.id })

            expect(yield* read(file)).toBe(next === "a redo" ? "2" : "0")
            const files = (yield* undosOf(sid)).flatMap((undo) => undo.files)
            expect(files.filter((item) => item.kind === "overwritten")).toEqual([])
          }),
        { git: true },
      ),
    )

  it.live(
    "a redo from another folder of the project brings back what the undo took there, but overwrites no edit there",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          const errors: string[] = []
          const off = yield* events.listen((evt) => {
            if (evt.type === Session.Event.Error.type)
              errors.push((evt.data as { error: { data: { message: string } } }).error.data.message)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)
          const at = (name: string) => path.join(dir, name)
          yield* Effect.promise(async () => {
            await fs.mkdir(at("app"))
            await fs.mkdir(at("other"))
          })
          const old = ["app/mine.ts", "other/main.ts", "other/edited.ts", "other/theirs.ts"]
          for (const name of old) yield* write(at(name), "0")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, at("app/mine.ts"), {
            next: "1",
            also: async () => {
              await fs.writeFile(at("other/main.ts"), "1")
              await fs.writeFile(at("other/edited.ts"), "1")
              await fs.writeFile(at("other/new.ts"), "NEW")
            },
          })
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          yield* write(at("other/edited.ts"), "THE USER'S")
          yield* write(at("other/theirs.ts"), "THE USER'S")

          const redone = yield* revert.unrevert({ sessionID: sid }).pipe(provideInstance(at("app")))

          expect(yield* read(at("app/mine.ts"))).toBe("1")
          expect(yield* read(at("other/main.ts"))).toBe("1")
          expect(yield* read(at("other/new.ts"))).toBe("NEW")
          expect(yield* read(at("other/edited.ts"))).toBe("THE USER'S")
          expect(yield* read(at("other/theirs.ts"))).toBe("THE USER'S")
          expect(errors).toEqual([
            "Redo kept 1 file as is because it was changed and lies outside the folder the session is in now (opencode recover has the undone version): other/edited.ts",
          ])
          expect(redone.revert).toBeUndefined()
          const [undo] = yield* undosOf(sid)
          yield* recoverAll(undo!)
          expect(yield* read(at("other/edited.recovered.ts"))).toBe("1")
        }),
      { git: true },
    ),
  )

  it.live(
    "a redo of one of two undone prompts says when git put no file back, and the redo of both brings them back",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          const errors: string[] = []
          const off = yield* events.listen((evt) => {
            if (evt.type === Session.Event.Error.type)
              errors.push((evt.data as { error: { data: { message: string } } }).error.data.message)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)
          const file = path.join(dir, "main.ts")
          yield* write(file, "0")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, file, { next: "1" })
          const two = yield* prompt(sid, dir)
          yield* fileStep(two.a, file, { next: "2" })
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          expect(yield* read(file)).toBe("0")
          const index = path.join(yield* storeOf(dir), "index")
          yield* Effect.promise(async () => {
            await fs.rename(index, `${index}-aside`)
            await fs.mkdir(index)
          })

          yield* revert.revert({ sessionID: sid, messageID: two.u.id }).pipe(
            Effect.ensuring(
              Effect.promise(async () => {
                await fs.rm(index, { recursive: true })
                await fs.rename(`${index}-aside`, index)
              }),
            ),
          )

          expect(errors).toHaveLength(1)
          expect(errors[0]).toContain(
            "The files undone before could not all be put back first. A redo of all undone messages tries again.",
          )

          expect((yield* revert.unrevert({ sessionID: sid })).revert).toBeUndefined()
          expect(yield* read(file)).toBe("2")
          expect(errors).toHaveLength(1)
        }),
      { git: true },
    ),
  )

  it.live(
    "a redo without edits saves nothing and leaves equal files untouched",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          yield* write(path.join(dir, "main.ts"), "0")
          yield* write(path.join(dir, "same.ts"), "SAME")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "main.ts"), {
            next: "1",
            also: () => fs.writeFile(path.join(dir, "new.ts"), "NEW"),
          })
          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          expect(yield* undosOf(sid)).toHaveLength(1)
          const before = (yield* Effect.promise(() => fs.stat(path.join(dir, "same.ts"), { bigint: true }))).ctimeNs

          yield* revert.unrevert({ sessionID: sid })

          expect(yield* read(path.join(dir, "main.ts"))).toBe("1")
          expect(yield* read(path.join(dir, "new.ts"))).toBe("NEW")
          expect((yield* Effect.promise(() => fs.stat(path.join(dir, "same.ts"), { bigint: true }))).ctimeNs).toBe(before)
          expect(yield* undosOf(sid)).toHaveLength(1)
        }),
      { git: true },
    ),
  )

  it.live(
    "the newer version of a file that a revert changed back can be recovered",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const events = yield* EventV2Bridge.Service
          const notices: string[] = []
          const off = yield* events.listen((evt) => {
            if (evt.type === "tui.toast.show") notices.push((evt.data as { message: string }).message)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => off)
          yield* write(path.join(dir, "main.ts"), "0")
          const sid = (yield* session.create({})).id
          const one = yield* prompt(sid, dir)
          yield* fileStep(one.a, path.join(dir, "main.ts"), {
            next: "1",
            also: () => fs.writeFile(path.join(dir, "new.ts"), "NEW"),
          })
          yield* write(path.join(dir, "main.ts"), "EDITED BY HAND")

          yield* revert.revert({ sessionID: sid, messageID: one.u.id })
          yield* revert.apply({ sessionID: sid })

          const [undo] = yield* undosOf(sid)
          expect(undo!.files.map((file) => [file.path, file.kind])).toEqual([
            ["main.ts", "changed"],
            ["new.ts", undefined],
          ])
          expect(notices).toEqual([
            `Undo removed 1 file and changed 1 back. For 30 days, get the content back with: opencode recover ${undo!.id}`,
          ])
          yield* recoverAll(undo!)
          expect(yield* read(path.join(dir, "main.ts"))).toBe("0")
          expect(yield* read(path.join(dir, "main.recovered.ts"))).toBe("EDITED BY HAND")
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

  describe("when files of the session are still on another machine", () => {
    /** One undone prompt that changed main.ts from 0 to 1. `lose` takes an object out of the store, `arrive` brings all back. */
    const copied = Effect.fnUntraced(function* (dir: string, waiting: Record<string, number> | undefined = { nas: 1 }) {
      const session = yield* Session.Service
      const snapshot = yield* Snapshot.Service
      const events = yield* EventV2Bridge.Service
      const errors: string[] = []
      const off = yield* events.listen((evt) => {
        if (evt.type === Session.Event.Error.type)
          errors.push((evt.data as { error: { data: { message: string } } }).error.data.message)
        return Effect.void
      })
      const asked: Parameters<Fetch>[0][] = []
      const answers = (output: Parameters<Fetch>[1]) => {
        fetch = async (input, result) => {
          asked.push(input)
          Object.assign(result, output)
        }
      }
      answers({ machines: [{ name: "nas", state: "fetching" }] })
      yield* Effect.addFinalizer(() => off.pipe(Effect.andThen(Effect.sync(() => (fetch = undefined)))))
      const file = path.join(dir, "main.ts")
      yield* write(file, "0")
      const sid = (yield* session.create({})).id
      const mark = (machines: Record<string, number>, sessionId: string = sid) =>
        session.setMetadata({ sessionID: sid, metadata: { vibeterm: { filesWaiting: { sessionId, machines } } } })
      if (waiting) yield* mark(waiting)
      const one = yield* prompt(sid, dir)
      const before = (yield* snapshot.track())!
      yield* fileStep(one.a, file, { next: "1" })
      const store = yield* storeOf(dir)
      const lost: string[] = []
      const lose = (id: string) =>
        Effect.promise(async () => {
          const object = path.join(store, "objects", id.slice(0, 2), id.slice(2))
          await fs.rename(object, `${object}-aside`)
          lost.push(object)
        })
      const arrive = Effect.promise(async () => {
        for (const object of lost.splice(0)) await fs.rename(`${object}-aside`, object)
      })
      return { sid, one, file, before, store, errors, asked, answers, mark, lose, arrive }
    })
    const refusal = (sid: SessionID, messageID: MessageID) =>
      Effect.gen(function* () {
        const revert = yield* SessionRevert.Service
        return yield* revert.revert({ sessionID: sid, messageID }).pipe(
          Effect.as(undefined),
          Effect.catchTag("UndoRefused", (error) => Effect.succeed(error.message)),
        )
      })
    const later = " Or use Revert messages to keep file changes."

    it.live(
      "an undo changes nothing, has the files fetched, and works once they are here",
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const { sid, one, file, before, errors, asked, lose, arrive } = yield* copied(dir)
            yield* lose(before)

            const message =
              "The files for this undo are still on nas. Nothing was changed. They are being fetched now; try again in a moment." + later
            expect(yield* refusal(sid, one.u.id)).toBe(message)

            expect(errors).toEqual([message])
            expect(asked).toEqual([{ sessionID: sid, machines: ["nas"], snapshots: [before] }])
            expect(yield* read(file)).toBe("1")
            expect((yield* session.get(sid)).revert).toBeUndefined()
            expect(yield* undosOf(sid)).toEqual([])

            yield* arrive
            expect(yield* refusal(sid, one.u.id)).toBeUndefined()
            expect(yield* read(file)).toBe("0")
            expect((yield* session.get(sid)).revert?.messageID).toBe(one.u.id)
            expect(asked).toHaveLength(1)
          }),
        { git: true },
      ),
    )

    it.live(
      "an undo is refused before it stops a background command",
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const jobs = yield* BackgroundJob.Service
            const { sid, one, before, lose } = yield* copied(dir)
            yield* jobs.start({ id: "job_1", type: "bash", title: "sleep", metadata: { parentSessionId: sid, background: true }, run: Effect.never })
            yield* tool(sid, one.a.id, { background: true, jobId: "job_1" })
            yield* lose(before)

            expect(yield* refusal(sid, one.u.id)).toContain("still on nas")

            expect((yield* jobs.get("job_1"))?.status).toBe("running")
            yield* jobs.cancel("job_1")
          }),
        { git: true },
      ),
    )

    it.live(
      "an undo is refused when only a folder of the snapshot is missing",
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => fs.mkdir(path.join(dir, "src")))
            yield* write(path.join(dir, "src", "a.ts"), "A")
            const { sid, one, file, before, store, asked, lose } = yield* copied(dir)
            const folder = (yield* Effect.promise(() => $`git --git-dir ${store} rev-parse ${before}:src`.text())).trim()
            yield* lose(folder)

            expect(yield* refusal(sid, one.u.id)).toContain("still on nas")

            expect(asked[0]!.snapshots).toContain(before)
            expect(yield* read(file)).toBe("1")
          }),
        { git: true },
      ),
    )

    for (const [name, output, message] of [
      [
        "says that the machine cannot be reached",
        { machines: [{ name: "nas", state: "unreachable" }] },
        "The files for this undo are still on nas, which cannot be reached now. Nothing was changed. Try again once it is back.",
      ],
      [
        "names each of several machines",
        { machines: [{ name: "desktop", state: "fetching" }, { name: "nas", state: "unreachable" }] },
        "The files for this undo are still on desktop, which they are being fetched from now, and on nas, which cannot be reached now. Nothing was changed. Try again later.",
      ],
      [
        "names the machine when no plugin fetches anything",
        {},
        "The files for this undo are still on nas. Nothing was changed. Try again once they have arrived.",
      ],
    ] as const)
      it.live(
        `the refusal ${name}`,
        provideTmpdirInstance(
          (dir) =>
            Effect.gen(function* () {
              const { sid, one, before, lose, answers } = yield* copied(dir)
              answers(output as Parameters<Fetch>[1])
              yield* lose(before)
              expect(yield* refusal(sid, one.u.id)).toBe(message + later)
            }),
          { git: true },
        ),
      )

    for (const [name, broken] of [
      ["never answers", () => new Promise<void>(() => {})],
      ["fails", () => Promise.reject(new Error("no such table"))],
    ] as const)
      it.live(
        `the undo is refused also when the plugin ${name}`,
        provideTmpdirInstance(
          (dir) =>
            Effect.gen(function* () {
              const { sid, one, before, lose } = yield* copied(dir)
              fetch = broken
              yield* lose(before)
              expect(yield* refusal(sid, one.u.id).pipe(Effect.provideService(SessionRevert.FetchWait, 50))).toBe(
                "The files for this undo are still on nas. Nothing was changed. Try again once they have arrived." + later,
              )
            }),
          { git: true },
        ),
      )

    for (const name of ["no machine is named", "the entry came with a copy of another session", "no machine has them any more"])
      it.live(
        `an undo without its snapshot goes on as before when ${name}`,
        provideTmpdirInstance(
          (dir) =>
            Effect.gen(function* () {
              const session = yield* Session.Service
              const { sid, one, file, before, lose, mark, asked, answers } = yield* copied(dir, {})
              if (name.startsWith("the entry")) yield* mark({ nas: 1 }, "ses_another")
              if (name.startsWith("no machine has")) {
                yield* mark({ nas: 1 })
                answers({ machines: [] })
              }
              yield* lose(before)

              expect(yield* refusal(sid, one.u.id)).toBeUndefined()

              expect(asked).toHaveLength(name.startsWith("no machine has") ? 1 : 0)
              expect(yield* read(file)).toBe("1")
              expect((yield* session.get(sid)).revert?.messageID).toBe(one.u.id)
            }),
          { git: true },
        ),
      )

    it.live(
      "an entry blocks nothing while the snapshots are here, nor an undo of messages only",
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const revert = yield* SessionRevert.Service
            const { sid, one, file, before, asked, lose } = yield* copied(dir)
            expect(yield* refusal(sid, one.u.id)).toBeUndefined()
            expect(yield* read(file)).toBe("0")
            yield* revert.unrevert({ sessionID: sid })
            expect(yield* read(file)).toBe("1")

            yield* lose(before)
            const undone = yield* revert.revert({ sessionID: sid, messageID: one.u.id, files: false })

            expect(undone.revert?.messageID).toBe(one.u.id)
            expect(asked).toEqual([])
          }),
        { git: true },
      ),
    )

    it.live(
      "a redo and a further undo keep the open undo until the snapshot from before it is here",
      provideTmpdirInstance(
        (dir) =>
          Effect.gen(function* () {
            const session = yield* Session.Service
            const revert = yield* SessionRevert.Service
            const { sid, one, file, errors, asked, lose, arrive } = yield* copied(dir)
            const two = yield* prompt(sid, dir)
            yield* fileStep(two.a, file, { next: "2" })
            yield* write(file, "edited")
            const { revert: open } = yield* revert.revert({ sessionID: sid, messageID: two.u.id })
            expect(yield* read(file)).toBe("1")
            yield* lose(open!.snapshot!)

            expect((yield* revert.unrevert({ sessionID: sid })).revert).toEqual(open)
            expect(errors).toEqual([
              "The files for this redo are still on nas. Nothing was changed. They are being fetched now; try again in a moment.",
            ])
            expect(yield* refusal(sid, one.u.id)).toContain("still on nas")
            expect((yield* session.get(sid)).revert).toEqual(open)
            expect(yield* read(file)).toBe("1")
            expect(asked.map((item) => item.snapshots)).toEqual([[open!.snapshot!], [open!.snapshot!]])

            yield* arrive
            expect((yield* revert.unrevert({ sessionID: sid })).revert).toBeUndefined()
            expect(yield* read(file)).toBe("edited")
          }),
        { git: true },
      ),
    )
  })
})
