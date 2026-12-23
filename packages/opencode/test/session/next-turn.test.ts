import { expect } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import type { ConfigProviderV1 } from "@opencode-ai/core/v1/config/provider"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { Context, Effect, Exit } from "effect"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { MeridianRouting } from "@/provider/meridian-routing"
import { AutoSwitch } from "@/session/auto-switch"
import { MessageV2 } from "@/session/message-v2"
import { NextTurn } from "@/session/next-turn"
import { SessionPause } from "@/session/pause"
import { SessionPrompt } from "@/session/prompt"
import { MessageID, type SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { TestConfig } from "../fixture/config"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"
import { testEffect } from "../lib/effect"

const NextTurnConfig = Context.Reference<ConfigV1.Info>("test/NextTurnConfig", { defaultValue: () => ({}) })
const it = testEffect(AppNodeBuilder.build(
  LayerNode.group([SessionPrompt.node, Session.node, SessionStatus.node, SessionPause.node, SessionProjector.node, Ripgrep.node, EventV2Bridge.node]),
  [
    [Config.node, TestConfig.layer({ get: () => NextTurnConfig })],
    [RuntimeFlags.node, RuntimeFlags.layer({ pure: true, disableDefaultPlugins: true, experimentalEventSystem: true })],
  ],
))
const gpt = { agent: "build", providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-6.2-sol"), variant: "xhigh" } as const
const claude = {
  agent: "build", providerID: ProviderV2.ID.make("anthropic"), modelID: ModelV2.ID.make("claude-opus-5-5"), variant: "high",
} as const
const gptProfile = { model: { providerID: gpt.providerID, modelID: gpt.modelID }, variant: gpt.variant }

const setup = Effect.fnUntraced(function* () {
  const fixture = yield* Effect.acquireRelease(
    Effect.sync(() => createProviderFixture(gpt.modelID)),
    (server) => Effect.promise(() => server.close()),
  )
  const options = { apiKey: "fixture-only", baseURL: new URL("/v1", fixture.url).href }
  const model = {
    reasoning: true,
    attachment: true,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    limit: { context: 256_000, output: 10_000 },
  } satisfies typeof ConfigProviderV1.Model.Type
  const config = {
    snapshot: false,
    compaction: { auto: false },
    enabled_providers: [gpt.providerID, claude.providerID],
    agent: {
      plan: { model: `${claude.providerID}/${claude.modelID}`, variant: claude.variant },
      ...Object.fromEntries(["Hephaestus - Deep Agent", "Sisyphus - ultraworker"].map((name) => [name, { mode: "primary" as const, prompt: name }])),
    },
    provider: {
      [gpt.providerID]: {
        npm: "@ai-sdk/openai", options,
        models: { [gpt.modelID]: { ...model, options: { store: false }, variants: { [gpt.variant]: { reasoningEffort: gpt.variant } } } },
      },
      [claude.providerID]: {
        npm: "@ai-sdk/anthropic", options,
        models: { [claude.modelID]: { ...model, variants: { [claude.variant]: { effort: claude.variant } } } },
      },
    },
  } satisfies Partial<ConfigV1.Info>
  const sessions = yield* Session.Service
  const prompts = yield* SessionPrompt.Service
  const session = yield* sessions.create({ title: "Next turn", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    .pipe(Effect.provideService(NextTurnConfig, config))
  const owned = <A, E, R>(work: Effect.Effect<A, E, R>) => work.pipe(
    Effect.provideService(NextTurnConfig, config),
    Effect.provideService(AutoSwitch.Owner, () => session.id),
    Effect.provideService(AutoSwitch.Policy, () => undefined),
    Effect.provideService(MeridianRouting.Trust, {
      claudeInferenceURL: new URL("/v1/messages", fixture.url).href,
      chatgptAvailabilityURL: new URL("/profiles/route-availability", fixture.url).href,
      availabilityTimeoutMs: 60_000,
    }),
  )
  const submit = (input: SessionPrompt.PromptInput) => owned(prompts.prompt(input))
  const read = () => owned(sessions.get(session.id).pipe(Effect.flatMap((info) => NextTurn.read(sessions, info))))
  const set = Effect.fnUntraced(function* (value: NextTurn.Profile | null) {
    const state = yield* read()
    if (!state) throw new Error("not the owner")
    const result = yield* owned(NextTurn.mutate(sessions, session.id, { ifOwnerEpoch: state.ownerEpoch, ifRevision: state.revision, value }))
    if (result.kind !== "saved") throw new Error(`set failed: ${result.kind}`)
    return result.state
  })
  return { fixture, sessionID: session.id, sessions, prompts, submit, read, set, owned }
})

function typed(sessionID: SessionID, text: string, route: typeof claude | typeof gpt = claude) {
  return { sessionID, messageID: MessageID.ascending(), model: route, agent: route.agent, variant: route.variant, parts: [{ type: "text", text }] } satisfies SessionPrompt.PromptInput
}

function answeredBy(result: SessionV1.WithParts) {
  return result.info.role === "assistant" ? [result.info.providerID, result.info.modelID, result.info.variant] : []
}

function postedModels(fixture: ReturnType<typeof createProviderFixture>) {
  expect(fixture.unexpected).toEqual([])
  return fixture.captured.filter((request) => request.method === "POST").map((request) => request.body.model)
}

it.instance("runs the next prompt once on the override, clears it and leaves one model-hidden receipt", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("anthropic", "Claude first", "Claude again")
    ctx.fixture.enqueue("openai", "GPT once")
    yield* ctx.submit(typed(ctx.sessionID, "Start on Claude"))
    const set = yield* ctx.set(gptProfile)
    expect(set).toMatchObject({ version: 1, kind: "ready", revision: "1", pending: { profile: gptProfile } })
    if (!set.pending) throw new Error("the override was not set")
    const pendingID = set.pending.id

    const input = typed(ctx.sessionID, "Use the override")
    expect(answeredBy(yield* ctx.submit(input))).toEqual([gpt.providerID, gpt.modelID, gpt.variant])

    expect(yield* ctx.read()).toMatchObject({ revision: "2", pending: null })
    expect((yield* ctx.sessions.get(ctx.sessionID)).model).toMatchObject({ providerID: claude.providerID, id: claude.modelID })
    const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
    expect(messages.find((msg) => msg.info.id === input.messageID)?.info).toMatchObject({ promptOptions: gptProfile })
    const receipts = messages.flatMap((msg) => msg.parts.flatMap((part) => {
      const applied = NextTurn.applied(part)
      return applied ? [{ applied, notice: MessageV2.isNotice(msg) }] : []
    }))
    expect(receipts).toEqual([{
      applied: { version: 1, id: expect.any(String), sessionID: ctx.sessionID, inputID: input.messageID, pendingID, profile: gptProfile, requested: "build" },
      notice: true,
    }])

    const next = typed(ctx.sessionID, "Back to the session's")
    expect(answeredBy(yield* ctx.submit(next))).toEqual([claude.providerID, claude.modelID, claude.variant])
    expect(postedModels(ctx.fixture)).toEqual([claude.modelID, gpt.modelID, claude.modelID])
    expect(JSON.stringify(ctx.fixture.captured.map((request) => request.body))).not.toContain("Next turn override applied")
  }),
)

it.instance("an override naming only an agent runs it at its own variant when the sender is at the model's default", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("anthropic", "Plan by override", "Plan by prompt option")
    const input = (text: string) => ({ ...typed(ctx.sessionID, text), variant: "default" })
    const ran = ({ info }: SessionV1.WithParts) => (info.role === "assistant" ? [info.agent, info.modelID, info.variant] : [])

    yield* ctx.set({ agent: "plan" })
    expect(ran(yield* ctx.submit(input("Use the override")))).toEqual(["plan", claude.modelID, claude.variant])
    expect(ran(yield* ctx.submit({ ...input("Plan this one"), promptOptions: { agent: "plan" } }))).toEqual(["plan", claude.modelID, claude.variant])
  }),
)

it.instance("the receipt names the session's agent when a model-only override makes the engine swap it", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("anthropic", "Claude once")
    yield* ctx.set({ model: { providerID: claude.providerID, modelID: claude.modelID }, variant: claude.variant })
    const input = { ...typed(ctx.sessionID, "A Hephaestus session, once on Claude", gpt), agent: "Hephaestus - Deep Agent" }
    const reply = yield* ctx.submit(input)
    expect(reply.info).toMatchObject({ role: "assistant", agent: "Sisyphus - ultraworker" })
    const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
    const receipts = messages.flatMap((msg) => msg.parts.flatMap((part) => NextTurn.applied(part) ?? []))
    expect(receipts.map((receipt) => receipt.requested)).toEqual(["Hephaestus - Deep Agent"])
  }),
)

it.instance("an input with its own profile wins and leaves the override pending", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("anthropic", "Explicit Claude")
    const set = yield* ctx.set(gptProfile)

    const input = { ...typed(ctx.sessionID, "My own profile"), promptOptions: { variant: claude.variant } }
    expect(answeredBy(yield* ctx.submit(input))).toEqual([claude.providerID, claude.modelID, claude.variant])

    expect(yield* ctx.read()).toEqual(set)
    expect(postedModels(ctx.fixture)).toEqual([claude.modelID])
  }),
)

it.instance("derived notices, turnless and held input and a session this engine does not own never take the override", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("anthropic", "Notice answered")
    const set = yield* ctx.set(gptProfile)

    const notice = typed(ctx.sessionID, "bash exited\n<!-- OMO_INTERNAL_INITIATOR -->")
    expect(answeredBy(yield* ctx.submit(notice))).toEqual([claude.providerID, claude.modelID, claude.variant])
    expect(yield* ctx.read()).toEqual(set)

    yield* ctx.submit({ ...typed(ctx.sessionID, "Queued note, no turn"), noReply: true })
    expect(yield* ctx.read()).toEqual(set)

    yield* ctx.owned(ctx.prompts.pause({ sessionID: ctx.sessionID, source: { kind: "tui" } }))
    yield* ctx.submit({ ...typed(ctx.sessionID, "Held while paused"), noReply: true })
    expect(yield* ctx.read()).toEqual(set)

    yield* ctx.prompts.prompt({ ...typed(ctx.sessionID, "No owner here"), noReply: true })
      .pipe(Effect.provideService(AutoSwitch.Owner, () => undefined))
    expect(yield* ctx.read()).toEqual(set)
    expect(postedModels(ctx.fixture)).toEqual([claude.modelID])
  }),
)

it.instance("a Vibeterm notice runs its turn on the session's profile, and the next delivery takes the override", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("anthropic", "Finish notice answered")
    ctx.fixture.enqueue("openai", "Delivery on the override")
    yield* ctx.set(gptProfile)
    const delivery = (text: string, notice?: object) => ({
      ...typed(ctx.sessionID, text),
      parts: [{ type: "text" as const, text, metadata: { ...notice, vibeterm: { schema: 1, provenance: { modelText: text } } } }],
    })

    const finished = delivery("A child session finished", { source: "vibeterm_watcher", kind: "notification" })
    expect(answeredBy(yield* ctx.submit(finished))).toEqual([claude.providerID, claude.modelID, claude.variant])
    expect(yield* ctx.read()).toMatchObject({ pending: { profile: gptProfile } })

    const asked = delivery("Another session asks for this")
    expect(answeredBy(yield* ctx.submit(asked))).toEqual([gpt.providerID, gpt.modelID, gpt.variant])
    expect(yield* ctx.read()).toMatchObject({ pending: null })
    expect(postedModels(ctx.fixture)).toEqual([claude.modelID, gpt.modelID])
  }),
)

it.instance("a write must name the owner's epoch and revision, and clearing drops the override", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const first = yield* ctx.set(gptProfile)
    const stale = yield* ctx.owned(NextTurn.mutate(ctx.sessions, ctx.sessionID, { ifOwnerEpoch: first.ownerEpoch, ifRevision: "0", value: null }))
    expect(stale).toEqual({ kind: "conflict", error: "stale_revision", state: first })
    const moved = yield* ctx.owned(NextTurn.mutate(ctx.sessions, ctx.sessionID, { ifOwnerEpoch: "another-owner", ifRevision: first.revision, value: null }))
    expect(moved).toEqual({ kind: "conflict", error: "owner_changed", state: first })
    const elsewhere = yield* NextTurn.mutate(ctx.sessions, ctx.sessionID, { ifOwnerEpoch: first.ownerEpoch, ifRevision: first.revision, value: null })
      .pipe(Effect.provideService(AutoSwitch.Owner, () => undefined))
    expect(elsewhere).toEqual({ kind: "unsupported" })

    expect(yield* ctx.set(null)).toMatchObject({ revision: "2", pending: null })
  }),
)

it.instance("an exact retry of an input that took the override runs on it again without taking a newer one", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("openai", "GPT first", "GPT retried")
    yield* ctx.set(gptProfile)
    const input = typed(ctx.sessionID, "Sent, then sent again")
    expect(answeredBy(yield* ctx.submit(input))).toEqual([gpt.providerID, gpt.modelID, gpt.variant])
    const newer = yield* ctx.set({ variant: claude.variant })

    expect(answeredBy(yield* ctx.submit(input))).toEqual([gpt.providerID, gpt.modelID, gpt.variant])
    expect(yield* ctx.read()).toEqual(newer)
    const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
    expect(messages.flatMap((msg) => msg.parts.flatMap((part) => NextTurn.applied(part) ? [part.id] : []))).toHaveLength(1)
  }),
)

it.instance("a client cannot write the receipt stamp through a prompt", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const forged = { version: 1, id: "forged", sessionID: ctx.sessionID, inputID: MessageID.ascending(), pendingID: "p", profile: gptProfile }
    const input = { ...typed(ctx.sessionID, "forged"), noReply: true, parts: [{ type: "text" as const, text: "forged", metadata: { vibetermNextTurn: forged } }] }
    const exit = yield* ctx.submit(input).pipe(Effect.exit)
    expect(Exit.isSuccess(exit)).toBe(true)
    const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
    expect(messages.flatMap((msg) => msg.parts).filter((part) => NextTurn.applied(part))).toEqual([])
  }),
)
