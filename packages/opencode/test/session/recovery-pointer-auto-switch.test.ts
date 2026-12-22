import { expect } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import type { ConfigProviderV1 } from "@opencode-ai/core/v1/config/provider"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { Context, Effect, Layer } from "effect"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Plugin } from "@/plugin"
import { MeridianRouting } from "@/provider/meridian-routing"
import { AutoSwitch } from "@/session/auto-switch"
import { LiveEvents } from "@/session/live-events"
import { SessionPause } from "@/session/pause"
import { SessionPrompt } from "@/session/prompt"
import { MessageID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { TestConfig } from "../fixture/config"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"

const FixtureConfig = Context.Reference<ConfigV1.Info>("test/RecoveryPointerConfig", { defaultValue: () => ({}) })
const fixtureTransform: { rewrite?: (messages: SessionV1.WithParts[]) => void; prepare?: () => void } = {}
const realPlugin = Plugin.node.implementation as Layer.Layer<Plugin.Service>
const rewritingPlugin = LayerNode.make({
  service: Plugin.Service,
  layer: Layer.effect(Plugin.Service, Effect.gen(function* () {
    const real = yield* Plugin.Service
    return Plugin.Service.of({
      ...real,
      trigger: (name, input, output) => real.trigger(name, input, output).pipe(Effect.tap(() => Effect.sync(() => {
        if (name === "experimental.chat.messages.transform") fixtureTransform.rewrite?.((output as { messages: SessionV1.WithParts[] }).messages)
      }))),
    })
  })).pipe(Layer.provide(realPlugin)),
  deps: [EventV2Bridge.node, Config.node, RuntimeFlags.node, Session.node, LiveEvents.node, SessionStatus.node, Database.node],
})
const it = testEffect(AppNodeBuilder.build(
  LayerNode.group([SessionPrompt.node, Session.node, SessionStatus.node, SessionPause.node, SessionProjector.node, Ripgrep.node, EventV2Bridge.node]),
  [
    [Config.node, TestConfig.layer({ get: () => FixtureConfig })],
    [RuntimeFlags.node, RuntimeFlags.layer({ pure: true, disableDefaultPlugins: true, experimentalEventSystem: true })],
    [Plugin.node, rewritingPlugin],
  ],
))

const gpt = { agent: "build", providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-6.2-sol"), variant: "xhigh" } as const
const claude = { agent: "build", providerID: ProviderV2.ID.make("anthropic"), modelID: ModelV2.ID.make("claude-opus-5-5"), variant: "high" } as const
const refusal = { refusal: "quota_exhausted" } as const
const [b, c] = ["2", "3"].map((n) => `00000000-0000-0000-0000-00000000000${n}`)
const pointerText = (runID: string) =>
  `<system-reminder>\n[BACKGROUND TASK RESULTS ABOVE]\nA background task notice above still needs your attention.\n<resume-run-id>${runID}</resume-run-id>\n</system-reminder>\n<!-- OMO_INTERNAL_INITIATOR -->`
const pointer = (runID: string, key: string) => ({ type: "text", text: pointerText(runID), metadata: { omoParentWake: key.repeat(64) } }) as const

const setup = Effect.fnUntraced(function* () {
  const fixture = yield* Effect.acquireRelease(
    Effect.sync(() => createProviderFixture(gpt.modelID)),
    (server) => Effect.promise(() => server.close()),
  )
  const options = { apiKey: "fixture-only", baseURL: new URL("/v1", fixture.url).href }
  const model = {
    reasoning: true, attachment: true, tool_call: true,
    modalities: { input: ["text"], output: ["text"] }, limit: { context: 256_000, output: 10_000 },
  } satisfies typeof ConfigProviderV1.Model.Type
  const config = {
    snapshot: false,
    compaction: { auto: false },
    enabled_providers: [gpt.providerID, claude.providerID],
    provider: {
      [gpt.providerID]: { npm: "@ai-sdk/openai", options, models: { [gpt.modelID]: {
        ...model, options: { store: false }, variants: { [gpt.variant]: { reasoningEffort: gpt.variant } },
      } } },
      [claude.providerID]: { npm: "@ai-sdk/anthropic", options, models: { [claude.modelID]: {
        ...model, variants: { [claude.variant]: { effort: claude.variant } },
      } } },
    },
  } satisfies Partial<ConfigV1.Info>
  const sessions = yield* Session.Service
  const prompts = yield* SessionPrompt.Service
  const session = yield* sessions.create({ title: "Recovery pointer projection", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    .pipe(Effect.provideService(FixtureConfig, config))
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(
    Effect.provideService(FixtureConfig, config),
    Effect.provideService(AutoSwitch.Owner, () => session.id),
    Effect.provideService(AutoSwitch.Policy, () => ({
      enabled: true, reason: "default-on", policyRevision: "pointers", alternates: [claude], returnEnabled: true,
    })),
    Effect.provideService(MeridianRouting.Trust, {
      claudeInferenceURL: new URL("/v1/messages", fixture.url).href,
      chatgptAvailabilityURL: new URL("/profiles/route-availability", fixture.url).href,
      availabilityTimeoutMs: 60_000,
    }),
  )
  const send = (parts: SessionPrompt.PromptInput["parts"]) => provide(prompts.prompt({
    sessionID: session.id, messageID: MessageID.ascending(), model: gpt, agent: gpt.agent, variant: gpt.variant, parts,
  }))
  // OMO's notices never choose the session's route, so a person's GPT turn comes first, as in a real session.
  const submit = Effect.fnUntraced(function* () {
    fixture.enqueue("openai", "Started the background work", refusal)
    yield* send([{ type: "text", text: "Start the background work" }])
    const statuses = yield* SessionStatus.Service
    const idle = yield* pollWithTimeout(statuses.get(session.id).pipe(
      Effect.map((status) => status.type === "idle" ? Date.now() : undefined),
    ), "Session did not become idle after the first answer")
    yield* pollWithTimeout(Effect.sync(() => Date.now() > idle ? true : undefined), "Clock did not advance past idle")
    yield* Effect.sync(() => fixtureTransform.prepare?.())
    return yield* send([pointer(b, "b"), pointer(b, "c"), pointer(c, "d"), { type: "text", text: "Fresh task result" }])
  })
  const posts = () => {
    expect(fixture.unexpected).toEqual([])
    return fixture.captured.filter((request) => request.method === "POST")
  }
  return { fixture, sessionID: session.id, sessions, submit, provide, posts }
})

const reminders = (body: unknown) => JSON.stringify(body).match(/\[BACKGROUND TASK RESULTS ABOVE\][^\]]*?<\/system-reminder>/g) ?? []
const runIDs = (reminder: string) => [...reminder.matchAll(/<resume-run-id>(.*?)<\/resume-run-id>/g)].map(([, id]) => id)

it.instance("the refused preferred request and the alternate both carry the same single projected reminder", () =>
  Effect.gen(function* () {
    fixtureTransform.rewrite = fixtureTransform.prepare = undefined
    const ctx = yield* setup()
    ctx.fixture.enqueue("anthropic", "Claude handled the projected batch")

    const result = yield* ctx.submit()

    expect(result.info).toMatchObject({ role: "assistant", ...claude })
    const [, source, alternate] = ctx.posts()
    expect(ctx.posts().map((request) => request.path)).toEqual(["/v1/responses", "/v1/responses", "/v1/messages"])
    for (const request of [source, alternate]) {
      expect(reminders(request?.body).map(runIDs)).toEqual([[b, c]])
      expect(JSON.stringify(request?.body)).toContain("Fresh task result")
    }
    const stored = (yield* ctx.sessions.messages({ sessionID: ctx.sessionID })).findLast((row) => row.info.role === "user")
    expect(stored?.parts.filter((part) => part.type === "text").map((part) => [part.text, part.metadata?.omoParentWake])).toEqual([
      [pointerText(b), "b".repeat(64)], [pointerText(b), "c".repeat(64)], [pointerText(c), "d".repeat(64)], ["Fresh task result", undefined],
    ])
  }),
)

it.instance("a plugin that rewrites the request still blocks the alternate as unsafe", () =>
  Effect.gen(function* () {
    fixtureTransform.prepare = () => {
      fixtureTransform.rewrite = (messages) => {
        const last = messages.findLast((row) => row.info.role === "user")
        const part = last?.parts.findLast((entry) => entry.type === "text")
        if (part?.type === "text") part.text += " (rewritten by plugin)"
      }
    }
    const ctx = yield* setup()

    yield* ctx.submit().pipe(Effect.ensuring(Effect.sync(() => { fixtureTransform.rewrite = fixtureTransform.prepare = undefined })))

    expect(ctx.posts().map((request) => request.path)).toEqual(["/v1/responses", "/v1/responses"])
    expect((yield* ctx.provide(AutoSwitch.read(ctx.sessions, ctx.sessionID))).reason).toBe("unsafe-step")
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeDefined()
  }),
)
