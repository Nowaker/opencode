import { expect } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { MessageTable } from "@opencode-ai/core/session/sql"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { eq } from "drizzle-orm"
import { Context, Effect, Schema } from "effect"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionPause } from "@/session/pause"
import { SessionPrompt } from "@/session/prompt"
import { MessageID } from "@/session/schema"
import { Session } from "@/session/session"
import { TestConfig } from "../fixture/config"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"
import { testEffect } from "../lib/effect"

const FixtureConfig = Context.Reference<ConfigV1.Info>("test/NoReplyMarkConfig", { defaultValue: () => ({}) })
const it = testEffect(AppNodeBuilder.build(
  LayerNode.group([SessionPrompt.node, SessionPause.node, Session.node, SessionProjector.node, EventV2Bridge.node, Database.node]),
  [
    [Config.node, TestConfig.layer({ get: () => FixtureConfig })],
    [RuntimeFlags.node, RuntimeFlags.layer({ pure: true, disableDefaultPlugins: true, experimentalEventSystem: true })],
  ],
))
const model = { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-6.2-sol") }

it.instance("marks only input admitted with noReply, in the row, the event and a fork", () => Effect.gen(function* () {
  const fixture = yield* Effect.acquireRelease(Effect.sync(() => createProviderFixture(model.modelID)),
    (server) => Effect.promise(() => server.close()))
  const config = { snapshot: false, enabled_providers: [model.providerID], provider: { [model.providerID]: { npm: "@ai-sdk/openai",
    options: { apiKey: "fixture-only", baseURL: new URL("/v1", fixture.url).href },
    models: { [model.modelID]: { tool_call: true, limit: { context: 100_000, output: 4096 } } } } } } satisfies ConfigV1.Info
  yield* Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const events = yield* EventV2Bridge.Service
    const { db } = yield* Database.Service
    const session = yield* sessions.create({ title: "Marks" })
    // What a client gets of the event. In memory its message is the object the engine works on, which can carry keys set to
    // undefined (`vibeterm` on a machine without an identity) that the encoding leaves out.
    const encode = Schema.encodeUnknownSync(SessionV1.Event.MessageUpdated.data)
    const published = new Map<string, object>()
    const off = yield* events.listen((event) => Effect.sync(() => {
      if (event.type !== SessionV1.Event.MessageUpdated.type) return
      const { info } = encode(event.data)
      published.set(info.id, info)
    }))
    yield* Effect.addFinalizer(() => off)
    const send = (text: string, options: { noReply?: boolean } = {}) => {
      const messageID = MessageID.ascending()
      return prompts.prompt({ sessionID: session.id, messageID, model, agent: "general", parts: [{ type: "text", text }], ...options })
        .pipe(Effect.as(messageID))
    }
    fixture.enqueue("openai", "Answer")
    const ordinary = yield* send("An ordinary prompt")
    const declined = yield* send("A note", { noReply: true })
    yield* prompts.pause({ sessionID: session.id, source: { kind: "tui" } })
    const held = yield* send("A held prompt", { noReply: false })

    const marks = (infos: readonly object[]) => infos.map((info) => "noReply" in info ? info.noReply : "absent")
    const row = (id: MessageID) => db.select({ data: MessageTable.data }).from(MessageTable).where(eq(MessageTable.id, id)).get()
    const ids = [ordinary, declined, held]
    expect(marks((yield* Effect.forEach(ids, row)).map((stored) => stored?.data ?? {}))).toEqual(["absent", true, "absent"])
    // The events are published before their prompt returns. One that is missing is another fault than one without its mark.
    expect(ids.filter((id) => !published.has(id))).toEqual([])
    expect(marks(ids.map((id) => published.get(id) ?? {}))).toEqual(["absent", true, "absent"])
    const forked = yield* sessions.messages({ sessionID: (yield* sessions.fork({ sessionID: session.id })).id })
    const copy = (text: string) => forked.find(({ parts }) => parts.some((part) => part.type === "text" && part.text === text))?.info ?? {}
    expect(marks([copy("An ordinary prompt"), copy("A note"), copy("A held prompt")])).toEqual(["absent", true, "absent"])
  }).pipe(Effect.provideService(FixtureConfig, config))
}))

it.instance("marks only input whose own fields name another profile than the session's, and keeps it on a resend and a fork", () =>
  Effect.gen(function* () {
    const other = { ...model, modelID: ModelV2.ID.make("gpt-6.2-other") }
    const limits = { tool_call: true, limit: { context: 100_000, output: 4096 } }
    const config = { snapshot: false, enabled_providers: [model.providerID], provider: { [model.providerID]: { npm: "@ai-sdk/openai",
      options: { apiKey: "fixture-only", baseURL: "http://127.0.0.1:1/v1" }, models: { [model.modelID]: limits, [other.modelID]: limits } } } } satisfies ConfigV1.Info
    yield* Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const { db } = yield* Database.Service
      const session = yield* sessions.create({ title: "Choices" })
      const send = (text: string, options: Partial<SessionPrompt.PromptInput>, messageID = MessageID.ascending()) =>
        prompts.prompt({ sessionID: session.id, messageID, noReply: true, parts: [{ type: "text", text }], ...options }).pipe(Effect.as(messageID))
      const first = yield* send("The first prompt", { model, agent: "general" })
      const plain = yield* send("Stamped with the session's own profile", { model, agent: "general" })
      const unnamed = yield* send("Names nothing", {})
      const chosen = yield* send("Names another model", { model: other, agent: "general" })
      yield* send("Names another model", { model: other, agent: "general" }, chosen)
      const after = yield* send("Stamped with the new choice", { model: other, agent: "general" })
      const derived = yield* send("A copied stamp", { model, agent: "general",
        parts: [{ type: "text", text: "<!-- OMO_INTERNAL_INITIATOR -->\nA copied stamp" }] })

      const mark = (info: object | undefined) => info && "profileChosen" in info ? info.profileChosen : "absent"
      const stored = yield* Effect.forEach([first, plain, unnamed, chosen, after, derived], (id) =>
        db.select({ data: MessageTable.data }).from(MessageTable).where(eq(MessageTable.id, id)).get())
      expect(stored.map((row) => mark(row?.data))).toEqual(["absent", "absent", "absent", true, "absent", "absent"])
      const forked = yield* sessions.messages({ sessionID: (yield* sessions.fork({ sessionID: session.id })).id })
      expect(forked.map(({ info }) => mark(info))).toEqual(["absent", "absent", "absent", true, "absent", "absent"])
    }).pipe(Effect.provideService(FixtureConfig, config))
  }))
