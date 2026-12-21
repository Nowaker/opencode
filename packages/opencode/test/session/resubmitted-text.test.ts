import { expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Effect, Schema } from "effect"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { MessageV2 } from "@/session/message-v2"
import { resolveResubmittedText, UnsupportedResubmissionSource } from "@/session/resubmitted-text"
import { Session } from "@/session/session"
import { MessageID, PartID } from "@/session/schema"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Session.node, MessageV2.node, SessionProjector.node])))
const model = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") }

it.instance("resolves an original outside the latest page without copying parts or old authority", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({})
    const original = yield* sessions.updateMessage({
      id: MessageID.ascending(), sessionID, role: "user", time: { created: 1 }, agent: "build", model,
    })
    const first = PartID.ascending()
    const second = PartID.ascending()
    const third = PartID.ascending()
    const text = "<!-- OMO_INTERNAL_INITIATOR -->\n\nDo this task.\n"
    const metadata = {
      vibetermApprovedAction: { receipt: "old" },
      vibetermNextTurn: { variant: "old" },
      vibetermInboxReceipt: { route: "old" },
      vibetermInboxRouteGuard: { model: "old" },
      vibeterm: { acceptedAt: "old", provenance: "old" },
      omoParentWake: "old",
    }
    const source = { sessionID, messageID: original.id }
    yield* sessions.updatePart({ ...source, id: third, type: "text", text: "ignored", ignored: true })
    yield* sessions.updatePart({ ...source, id: second, type: "text", text: "derived", synthetic: true })
    yield* sessions.updatePart({ ...source, id: first, type: "text", text, metadata })
    const before = yield* MessageV2.get(source)
    const linked = yield* sessions.updateMessage({
      ...original, id: MessageID.ascending(), time: { created: 2 }, agent: "plan", resubmittedFrom: original.id,
    })
    const page = yield* MessageV2.page({ sessionID, limit: 1 })
    expect(page.items.map((item) => item.info.id)).toEqual([linked.id])
    expect(Schema.decodeUnknownSync(SessionV1.WithParts)(JSON.parse(JSON.stringify(page.items[0])))).toMatchObject({
      info: { id: linked.id, resubmittedFrom: original.id, agent: "plan", time: { created: 2 } }, parts: [],
    })
    expect(yield* resolveResubmittedText(source)).toStrictEqual([
      { type: "text", text, synthetic: undefined, ignored: undefined },
      { type: "text", text: "derived", synthetic: true, ignored: undefined },
      { type: "text", text: "ignored", synthetic: undefined, ignored: true },
    ])
    expect(yield* MessageV2.get(source)).toEqual(before)
    expect(yield* MessageV2.get({ sessionID, messageID: linked.id })).toMatchObject({ parts: [] })
    expect(yield* Effect.flip(resolveResubmittedText({ sessionID, messageID: linked.id })))
      .toBeInstanceOf(UnsupportedResubmissionSource)
  }),
)

it.instance("refuses unknown IDs, foreign sessions, assistants and mixed text/file input", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({})
    const other = yield* sessions.create({})
    const messageID = MessageID.ascending()
    yield* sessions.updateMessage({ id: messageID, sessionID, role: "user", time: { created: 1 }, agent: "build", model })
    const assistant = yield* sessions.updateMessage({
      id: MessageID.ascending(), sessionID, role: "assistant", time: { created: 2 }, agent: "build", mode: "build",
      parentID: messageID, ...model, path: { cwd: "/fixture", root: "/fixture" }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    yield* sessions.updatePart({ id: PartID.ascending(), sessionID, messageID: assistant.id, type: "text", text: "reply" })
    yield* sessions.updatePart({ id: PartID.ascending(), sessionID, messageID, type: "text", text: "input" })
    yield* sessions.updatePart({ id: PartID.ascending(), sessionID, messageID, type: "file", mime: "text/plain", url: "file:///fixture" })
    expect(yield* Effect.flip(resolveResubmittedText({ sessionID, messageID: MessageID.ascending() })))
      .toMatchObject({ name: "NotFoundError" })
    expect(yield* Effect.flip(resolveResubmittedText({ sessionID: other.id, messageID })))
      .toMatchObject({ name: "NotFoundError" })
    expect(yield* Effect.flip(resolveResubmittedText({ sessionID, messageID: assistant.id })))
      .toBeInstanceOf(UnsupportedResubmissionSource)
    expect(yield* Effect.flip(resolveResubmittedText({ sessionID, messageID })))
      .toBeInstanceOf(UnsupportedResubmissionSource)
  }),
)
