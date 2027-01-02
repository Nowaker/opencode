import { expect } from "bun:test"
import { Effect } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionCompaction } from "@/session/compaction"
import { SessionRevert } from "@/session/revert"
import { MessageID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionSummary } from "@/session/summary"
import { testEffect } from "../lib/effect"
import { commitHoldWhileWaiting, writerDatabase, writerRoot } from "./transfer-hold-writer.fixture"

const it = testEffect(LayerNode.compile(
  LayerNode.group([writerRoot, SessionRevert.node, SessionCompaction.node, SessionSummary.node]),
  [[Database.node, writerDatabase]],
))
const model = { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-4") }

for (const action of ["revert", "unrevert"] as const) {
  it.instance(`preserves message-only ${action} state when the source hold lands while waiting for the writer`, () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const revert = yield* SessionRevert.Service
      const { id: sessionID } = yield* sessions.create({})
      const messageID = MessageID.ascending()
      yield* sessions.updateMessage({ id: messageID, sessionID, role: "user", model, agent: "build", time: { created: 1 } })
      const input = { sessionID, messageID, files: false }
      const before = action === "unrevert" ? (yield* revert.revert(input)).revert : undefined

      yield* commitHoldWhileWaiting(sessionID, (action === "revert" ? revert.revert(input) : revert.unrevert({ sessionID }))
        .pipe(Effect.option))

      expect((yield* sessions.get(sessionID)).revert).toEqual(before)
    }),
  )
}

it.instance("does not add compaction history when the source hold lands while waiting for the writer", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const compaction = yield* SessionCompaction.Service
    const { id: sessionID } = yield* sessions.create({})

    yield* commitHoldWhileWaiting(sessionID, compaction.create({ sessionID, agent: "build", model, auto: false, created: 1 })
      .pipe(Effect.option))

    expect(yield* sessions.messages({ sessionID })).toEqual([])
  }),
)

it.instance("silently leaves user diffs alone when the source hold lands during summarization", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const summary = yield* SessionSummary.Service
    const { id: sessionID } = yield* sessions.create({})
    const messageID = MessageID.ascending()
    const diffs = [{ file: "original.txt", patch: "old diff", additions: 1, deletions: 0 }]
    yield* sessions.updateMessage({
      id: messageID, sessionID, role: "user", model, agent: "build", time: { created: 1 }, summary: { diffs },
    })

    yield* commitHoldWhileWaiting(sessionID, summary.summarize({ sessionID, messageID }))

    expect(yield* summary.diff({ sessionID, messageID })).toEqual(diffs)
  }),
)
