import type { StepFailureDecision } from "@opencode-ai/plugin"
import { expect, test } from "bun:test"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import path from "node:path"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import type { ConfigProviderV1 } from "@opencode-ai/core/v1/config/provider"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Context, Deferred, Effect, Fiber, Layer, Logger, Schema } from "effect"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { MCP } from "@/mcp"
import { MeridianRouting } from "@/provider/meridian-routing"
import { Plugin } from "@/plugin"
import { AutoSwitch } from "@/session/auto-switch"
import { BackgroundTask } from "@/session/background-task"
import { SessionCompaction } from "@/session/compaction"
import { MovedPromptAliases } from "@/session/moved-prompt-aliases"
import { SessionPause } from "@/session/pause"
import { SessionPrompt } from "@/session/prompt"
import { MessageID, SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { Todo } from "@/session/todo"
import { TodoMerge } from "@opencode-ai/core/session/todo-merge"
import { TestConfig } from "../fixture/config"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"

const MatrixConfig = Context.Reference<ConfigV1.Info>("test/AutoSwitchMatrixConfig", { defaultValue: () => ({}) })
/** What a plugin adds to the headers of each request to that provider. */
const PluginHeaders = Context.Reference<{ readonly providerID?: string; readonly headers?: Record<string, string> }>(
  "test/AutoSwitchMatrixPluginHeaders", { defaultValue: () => ({}) })
/** Runs while a request to that provider is put together, before it is asked whether it may still go. */
const BeforeRequest = Context.Reference<(providerID: string) => Effect.Effect<void>>(
  "test/AutoSwitchMatrixBeforeRequest", { defaultValue: () => () => Effect.void })
/** What a plugin decides about a step that failed for good. */
const StepDecision = Context.Reference<StepFailureDecision | undefined>("test/AutoSwitchMatrixStepDecision", { defaultValue: () => undefined })
const RequestTail = Context.Reference<((input: unknown) => string | undefined | Promise<string | undefined>) | undefined>(
  "test/AutoSwitchMatrixRequestTail", { defaultValue: () => undefined })
const plugin = Layer.succeed(Plugin.Service, Plugin.Service.of({
  init: () => Effect.void,
  list: () => Effect.map(RequestTail, (observe) => observe ? [{ "experimental.chat.request.tail": async () => {} }] : []),
  trigger: (name, input, output) => Effect.gen(function* () {
    if (name === "experimental.session.step.failed") return { ...Object.assign(output as object, { decision: yield* StepDecision }), ...output }
    if (name === "experimental.chat.request.tail") {
      const observe = yield* RequestTail
      if (!observe) return yield* Effect.die("absent request tail was dispatched")
      return { ...output, text: yield* Effect.promise(async () => observe(input)) }
    }
    if (name !== "chat.headers") return output
    const added = yield* PluginHeaders
    const { model } = input as { model: { providerID: string } }
    yield* (yield* BeforeRequest)(model.providerID)
    return model.providerID === added.providerID ? { ...output, headers: { ...(output as { headers: object }).headers, ...added.headers } } : output
  }),
} satisfies Plugin.Interface))
const matrix = (experimentalCodeMode: boolean) => testEffect(AppNodeBuilder.build(
  LayerNode.group([SessionPrompt.node, Session.node, SessionStatus.node, SessionPause.node, SessionCompaction.node, SessionProjector.node, Ripgrep.node, EventV2Bridge.node, MCP.node]),
  [
    [Config.node, TestConfig.layer({ get: () => MatrixConfig })],
    [Plugin.node, plugin],
    [RuntimeFlags.node, RuntimeFlags.layer({ pure: true, disableDefaultPlugins: true, experimentalEventSystem: true, experimentalCodeMode })],
  ],
))
const it = matrix(false)
const codeMode = matrix(true)
const gpt = {
  agent: "build", providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-6.2-sol"), variant: "xhigh",
} as const
const gptMax = { ...gpt, variant: "max" } as const
const claude = {
  agent: "build", providerID: ProviderV2.ID.make("anthropic"), modelID: ModelV2.ID.make("claude-opus-5-5"), variant: "high",
} as const
type Route = { readonly agent: string; readonly providerID: ProviderV2.ID; readonly modelID: ModelV2.ID; readonly variant: string }

const reverseFamilies = [
  ["gpt-6.2-astra", "high", "claude-fable-5-2", "high"],
  ["gpt-6.1-terra", "medium", "claude-sonnet-5-5", "high"],
  ["gpt-6-luna", "low", "claude-haiku-5-5", "low"],
  ["gpt-6-luna-fast", "low", "claude-haiku-5-5", "low"],
] as const

const gptReasoning = { text: "matrix-gpt-private-reasoning", encryptedContent: "matrix-gpt-encrypted-blob" } as const
const claudeReasoning = { text: "matrix-claude-private-thinking", signature: "matrix-claude-signature" } as const
const toolInput = { todos: [{ content: "matrix-tool-result", status: "completed", priority: "high" }] } as const
const toolOutput = TodoMerge.answer(TodoMerge.merge([], toolInput.todos))
const gptTool = { name: "todowrite", input: toolInput, id: "call_matrix_native_gpt" } as const
const claudeTool = { ...gptTool, id: "toolu_matrix_native_claude" } as const
const refusal = { refusal: "quota_exhausted" } as const
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"

/** Whether it moves, or for how many milliseconds that holds. */
type EarlyAnswer = boolean | number
type Early = (move: "leave" | "return", facts: { readonly compacted: boolean; readonly lastRequestAt?: number; readonly returnedAt?: number }) =>
  EarlyAnswer | Promise<EarlyAnswer>

const setup = Effect.fnUntraced(function* (fixtureOptions: {
  readonly claudeInputLimit?: number
  readonly gptInputLimit?: number
  readonly pinnedProfile?: string
  /** An account pin on the home provider, by where it comes from. */
  readonly homePin?: { readonly from: "model" | "provider" | "plugin"; readonly providerID: string }
  readonly agent?: ConfigV1.Info["agent"]
  readonly routes?: { readonly source: Route; readonly target: Route }
  readonly disableClaudeEffort?: boolean
  readonly managedClaude?: boolean
  readonly restrictedClaude?: boolean
  /** Claude thinks with a fixed budget, as older models do. */
  readonly manualThinking?: boolean
  /** The switch is turned off once this provider got its first request. */
  readonly oneStepAway?: "openai" | "anthropic"
  /** The session is a subagent's. Its run waits while it is parked, so fork the prompt. */
  readonly child?: boolean
  readonly port?: number
  readonly compaction?: ConfigV1.Info["compaction"]
  readonly queuedPrompts?: ConfigV1.Info["queued_prompts"]
  readonly observePreference?: (preference: string, returnPreference: string, effort: string | null | undefined) => void
  readonly afterAvailability?: "policy-revision" | "route-removed"
  /** Whether the session moves although neither side refused anything; never, when left out. */
  readonly early?: Early
  /** The strategy the policy names; "low" when left out. */
  readonly when?: string
  /** A route the policy names although this engine has no such model or agent. */
  readonly missing?: Route
  /** One more model of a side, which the policy offers behind the first. */
  readonly second?: Route
} = {}) {
  const openai = fixtureOptions.routes?.source ?? gpt
  const anthropic = fixtureOptions.routes?.target ?? claude
  const second = fixtureOptions.second
  const fixture = yield* Effect.acquireRelease(
    Effect.sync(() => createProviderFixture(openai.modelID, fixtureOptions.port,
      second?.providerID === openai.providerID ? [second.modelID] : [])),
    (server) => Effect.promise(() => server.close()),
  )
  const options = { apiKey: "fixture-only", baseURL: new URL("/v1", fixture.url).href }
  const managedOrigin = `http://meridian-proxy.localhost:${fixture.url.port}`
  const model = {
    reasoning: true,
    attachment: true,
    tool_call: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    limit: { context: 256_000, output: 10_000 },
  } satisfies typeof ConfigProviderV1.Model.Type
  const pin = { "X-Meridian-Profile": "matrix-pin" }
  const pinned = (from: string, providerID: string) => fixtureOptions.homePin?.from === from && fixtureOptions.homePin.providerID === providerID
  const pinnedOptions = (providerID: string, value: object) => pinned("provider", providerID) ? { ...value, headers: pin } : value
  const secondModel = (side: Route, effort: string) => second?.providerID === side.providerID
    ? { [second.modelID]: { ...model, variants: { [second.variant]: { [effort]: second.variant } } } } : {}
  const config = {
    snapshot: false,
    compaction: fixtureOptions.compaction ?? { auto: false },
    queued_prompts: fixtureOptions.queuedPrompts,
    agent: fixtureOptions.agent,
    enabled_providers: [gpt.providerID, claude.providerID],
    provider: {
      [openai.providerID]: {
        npm: "@ai-sdk/openai", options: pinnedOptions(openai.providerID, options),
        models: { [openai.modelID]: {
          ...model, limit: { ...model.limit, input: fixtureOptions.gptInputLimit }, options: { store: false }, variants: {
            [openai.variant]: { reasoningEffort: openai.variant }, max: { reasoningEffort: "max" },
          },
          headers: fixtureOptions.pinnedProfile ? { "x-meridian-profile": fixtureOptions.pinnedProfile }
            : pinned("model", openai.providerID) ? pin : undefined,
        }, ...secondModel(openai, "reasoningEffort") },
      },
      [anthropic.providerID]: {
        npm: "@ai-sdk/anthropic", options: pinnedOptions(anthropic.providerID, fixtureOptions.managedClaude ? { ...options, baseURL: `${managedOrigin}/v1` } : options),
        models: { [anthropic.modelID]: {
          ...model, limit: { ...model.limit, input: fixtureOptions.claudeInputLimit }, variants: {
            medium: { effort: "medium" },
            [anthropic.variant]: {
              effort: anthropic.variant, disabled: fixtureOptions.disableClaudeEffort,
              ...(fixtureOptions.manualThinking && { thinking: { type: "enabled", budgetTokens: 1024 } }),
            },
          },
          headers: fixtureOptions.restrictedClaude ? { "x-meridian-require": "restricted" }
            : pinned("model", anthropic.providerID) ? pin : undefined,
        }, ...secondModel(anthropic, "effort") },
      },
    },
  } satisfies Partial<ConfigV1.Info>
  const sessions = yield* Session.Service
  const prompts = yield* SessionPrompt.Service
  const parent = fixtureOptions.child ? yield* sessions.create({ title: "Parent" }) : undefined
  const session = yield* sessions.create({ parentID: parent?.id, title: "Meridian routing matrix", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    .pipe(Effect.provideService(MatrixConfig, config))
  const run = <A, E, R>(work: Effect.Effect<A, E, R>, owner: SessionID | undefined = session.id) => work.pipe(
    Effect.provideService(MatrixConfig, config),
    Effect.provideService(PluginHeaders, fixtureOptions.homePin?.from === "plugin" ? { providerID: fixtureOptions.homePin.providerID, headers: pin } : {}),
    Effect.provideService(AutoSwitch.Owner, () => owner),
    Effect.provideService(AutoSwitch.Policy, ({ source, preference, returnPreference }) => {
      fixtureOptions.observePreference?.(preference, returnPreference, source?.variant)
      const afterAvailability = fixture.captured.some((request) => request.wire === "availability")
      return {
        enabled: !fixtureOptions.oneStepAway || !fixture.captured.some((request) => request.wire === fixtureOptions.oneStepAway),
        reason: "default-on",
        policyRevision: afterAvailability && fixtureOptions.afterAvailability === "policy-revision" ? "changed" : "matrix",
        alternates: afterAvailability && fixtureOptions.afterAvailability === "route-removed" ? [] :
          [source?.providerID === anthropic.providerID ? openai : anthropic, ...[fixtureOptions.missing, second].filter((route) => route !== undefined)],
        returnEnabled: true,
        when: fixtureOptions.when ?? "low",
      }
    }),
    Effect.provideService(AutoSwitch.EarlyPolicy, async ({ move, ...facts }) => {
      const answer = await fixtureOptions.early?.(move, facts)
      return answer ? { cause: "fixture side is low", validUntil: Date.now() + (answer === true ? 60_000 : answer) } : undefined
    }),
    Effect.provideService(MeridianRouting.Trust, {
      claudeInferenceURL: fixtureOptions.managedClaude ? undefined : new URL("/v1/messages", fixture.url).href,
      dataProxy: fixtureOptions.managedClaude ? { version: 1, origin: managedOrigin, inferencePaths: { anthropic: "/v1/messages" } } : undefined,
      chatgptAvailabilityURL: new URL("/profiles/route-availability", fixture.url).href,
      availabilityTimeoutMs: 60_000,
      availabilityRereadMs: 0,
    }),
  )
  const submit = (input: SessionPrompt.PromptInput) => run(prompts.prompt(input))
  return { fixture, sessionID: session.id, sessions, submit, run }
})

function submission(sessionID: SessionID, model: Route, text: string) {
  return { sessionID, messageID: MessageID.ascending(), model, agent: model.agent, variant: model.variant, parts: [{ type: "text", text }] } satisfies SessionPrompt.PromptInput
}

// The preference reaches the managed route only because the preservation allowlist names it, and that allowlist is read
// once when the engine loads. These cases therefore run in a child process whose allowlist names the fixture's route.
const managedPort = process.env.AUTO_SWITCH_MATRIX_MANAGED_PORT
if (managedPort) {
  for (const preference of ["on", "off", "inherit"] as const) {
    it.instance(`preserves Claude pool ${preference} from readiness through managed native inference`, () =>
      Effect.gen(function* () {
        const ctx = yield* setup({ managedClaude: true, port: Number(managedPort) })
        yield* ctx.sessions.setCybersecPreservation({ sessionID: ctx.sessionID, preference, current: () => Effect.succeed(true) })
        ctx.fixture.enqueue("openai", refusal)
        ctx.fixture.enqueue("anthropic", "Claude used the requested pool")
        const input = submission(ctx.sessionID, gpt, "Use the requested pool.")

        expectAnswer(yield* ctx.submit(input), claude, input.messageID, "Claude used the requested pool")
        expect(ctx.fixture.captured.filter((request) => request.wire === "availability" || request.wire === "anthropic").map((request) => ({
          method: request.method,
          preference: request.headers["x-meridian-cybersec-preservation"],
          attribution: request.headers["x-meridian-client"],
        }))).toEqual(["GET", "POST"].map((method) => ({ method, preference: preference === "inherit" ? undefined : preference, attribution: undefined })))
      }),
    )
  }
} else {
  test("managed native inference keeps the Claude pool preference on an allowlisted managed route", async () => {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
    const port = probe.port
    await probe.stop(true)
    const child = Bun.spawn(
      [process.execPath, "test", import.meta.path, "--timeout", "30000", "-t", "from readiness through managed native inference"],
      {
        cwd: path.resolve(import.meta.dir, "../.."),
        env: {
          ...process.env,
          AUTO_SWITCH_MATRIX_MANAGED_PORT: String(port),
          VIBETERM_MERIDIAN_PRESERVATION_ENDPOINTS: JSON.stringify([`http://meridian-proxy.localhost:${port}/v1/messages`]),
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    try {
      const [code, output, errors] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      const report = `${output}\n${errors}`
      if (code !== 0) throw new Error(report)
      expect(report).toMatch(/\b3 pass\b/)
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM")
      await child.exited
    }
  }, 120_000)
}

for (const choice of ["on", "inherit"] as const) {
  it.instance(`uses a per-turn ${choice} instead of saved off, then restores the saved policy input`, () => Effect.gen(function* () {
    const observed: string[][] = []
    const ctx = yield* setup({ observePreference: (preference, autoReturn) => observed.push([preference, autoReturn]) })
    expect(yield* ctx.sessions.updateAutoSwitch({
      sessionID: ctx.sessionID, revision: 0, preference: "off", returnPreference: "off", episode: undefined,
      current: () => Effect.succeed(true),
    })).toBeTruthy()
    ctx.fixture.enqueue("openai", "First answer", "Second answer")
    const input = submission(ctx.sessionID, gpt, "First prompt")
    const promptOptions = { autoSwitch: choice, autoReturn: choice, priority: "P2" } as const
    const result = yield* ctx.submit({ ...input, promptOptions })
    expectAnswer(result, gpt, input.messageID, "First answer")
    expect(observed.length).toBeGreaterThan(0)
    expect(observed).toEqual(observed.map(() => [choice, choice]))
    const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
    expect(messages.find(({ info }) => info.id === input.messageID)?.info).toMatchObject({ promptOptions })
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID))).toMatchObject({ preference: "off", returnPreference: "off" })
    observed.length = 0
    const next = submission(ctx.sessionID, gpt, "Second prompt")
    expectAnswer(yield* ctx.submit(next), gpt, next.messageID, "Second answer")
    expect(observed.length).toBeGreaterThan(0)
    expect(observed).toEqual(observed.map(() => ["off", "off"]))
  }))
}

it.instance("runs one turn on the prompt's one-turn model, then the next prompt goes back to the session's", () => Effect.gen(function* () {
  const ctx = yield* setup()
  ctx.fixture.enqueue("anthropic", "Claude first", "Claude again")
  ctx.fixture.enqueue("openai", "GPT once")
  const first = submission(ctx.sessionID, claude, "First prompt")
  expectAnswer(yield* ctx.submit(first), claude, first.messageID, "Claude first")

  const promptOptions = {
    priority: "P1", model: { providerID: gpt.providerID, modelID: gpt.modelID }, variant: gpt.variant,
  } as const
  const once = { ...submission(ctx.sessionID, claude, "Once on GPT"), promptOptions }
  expectAnswer(yield* ctx.submit(once), gpt, once.messageID, "GPT once")
  expect((yield* ctx.sessions.get(ctx.sessionID)).model).toMatchObject({ providerID: claude.providerID, id: claude.modelID, variant: claude.variant })

  const nextID = MessageID.ascending()
  const next = yield* ctx.submit({ sessionID: ctx.sessionID, messageID: nextID, parts: [{ type: "text", text: "Back to the session's" }] })
  expect(next.info).toMatchObject({ role: "assistant", parentID: nextID, providerID: claude.providerID, modelID: claude.modelID })
  expect(next.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual(["Claude again"])

  const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
  expect(messages.find(({ info }) => info.id === once.messageID)?.info).toMatchObject({
    role: "user", agent: claude.agent, model: { providerID: gpt.providerID, modelID: gpt.modelID, variant: gpt.variant }, promptOptions,
  })
  expectPosts(ctx.fixture, ["/v1/messages", "/v1/responses", "/v1/messages"])
}))

it.instance("backs up a marked Claude managed pool refusal with one GPT attempt without changing the preferred model", () => Effect.gen(function* () {
  const ctx = yield* setup()
  ctx.fixture.enqueue("anthropic", { refusal: "managed_pool_blocked" })
  ctx.fixture.enqueue("openai", "GPT backup")
  const input = submission(ctx.sessionID, claude, "Use backup if the pool is unavailable.")

  const result = yield* ctx.submit(input)
  expectPosts(ctx.fixture, ["/v1/messages", "/v1/responses"])
  expectAnswer(result, gpt, input.messageID, "GPT backup")
  expect((yield* ctx.sessions.get(ctx.sessionID)).model).toMatchObject({ providerID: claude.providerID, id: claude.modelID, variant: claude.variant })
}))

it.instance("backs up a marked GPT managed pool refusal with one Claude attempt", () => Effect.gen(function* () {
  const ctx = yield* setup()
  ctx.fixture.enqueue("openai", { refusal: "managed_pool_blocked" })
  ctx.fixture.enqueue("anthropic", "Claude backup")
  const input = submission(ctx.sessionID, gpt, "Use backup if the pool is unavailable.")

  expectAnswer(yield* ctx.submit(input), claude, input.messageID, "Claude backup")
  expectPosts(ctx.fixture, ["/v1/responses", "/v1/messages"])
}))

it.instance("accepts legacy Claude quota proof without a response marker", () => Effect.gen(function* () {
  const ctx = yield* setup()
  ctx.fixture.enqueue("anthropic", refusal)
  ctx.fixture.enqueue("openai", "GPT backup")
  const input = submission(ctx.sessionID, claude, "Use backup if quota is exhausted.")

  expectAnswer(yield* ctx.submit(input), gpt, input.messageID, "GPT backup")
  expectPosts(ctx.fixture, ["/v1/messages", "/v1/responses"])
}))

for (const source of ["unmarked Claude", "marked restricted Claude", "unmarked GPT", "Claude without proof", "Claude with a different request receipt"] as const) {
  it.instance(`does not switch for a managed pool refusal from ${source}`, () => Effect.gen(function* () {
    const ctx = yield* setup({ restrictedClaude: source === "marked restricted Claude" })
    const wire = source === "unmarked GPT" ? "openai" : "anthropic"
    const untrusted = {
      refusal: "managed_pool_blocked",
      omitResponseMarker: source.startsWith("unmarked") || source === "Claude without proof",
      claudeFailure: source === "Claude without proof" ? "missing-proof" :
        source === "Claude with a different request receipt" ? "wrong-request" : undefined,
    } as const
    ctx.fixture.enqueue(wire, untrusted, untrusted, "Asked a third time")
    ctx.fixture.enqueue(wire === "anthropic" ? "openai" : "anthropic", "Unexpected backup")
    const input = submission(ctx.sessionID, wire === "anthropic" ? claude : gpt, "Do not switch on untrusted evidence.")

    yield* ctx.submit(input)
    if (source === "marked restricted Claude") {
      expect(ctx.fixture.captured.find((request) => request.wire === "anthropic")?.headers["x-meridian-require"]).toBe("restricted")
    }
    const path = wire === "anthropic" ? "/v1/messages" : "/v1/responses"
    expectPosts(ctx.fixture, [path, path])
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeDefined()
  }))
}

it.instance("switches after an ambiguous failure only once a request of its own is refused with proof", () => Effect.gen(function* () {
  const ctx = yield* setup()
  ctx.fixture.enqueue("anthropic", { claudeFailure: "retryable" }, { refusal: "managed_pool_blocked" }, { refusal: "managed_pool_blocked" })
  ctx.fixture.enqueue("openai", "GPT backup")
  const input = submission(ctx.sessionID, claude, "Use backup once it is certain.")

  expectAnswer(yield* ctx.submit(input), gpt, input.messageID, "GPT backup")
  expectPosts(ctx.fixture, ["/v1/messages", "/v1/messages", "/v1/messages", "/v1/responses"])
}))

for (const reason of ["policy-revision", "route-removed"] as const) {
  it.instance(`records target request fence refusal: ${reason}`, () => Effect.gen(function* () {
    const ctx = yield* setup({ afterAvailability: reason })
    ctx.fixture.enqueue("anthropic", refusal)
    ctx.fixture.enqueue("openai", "Unexpected backup")

    yield* ctx.submit(submission(ctx.sessionID, claude, "Check the alternate request fence."))

    expect(ctx.fixture.captured.some((request) => request.wire === "availability")).toBe(true)
    expectPosts(ctx.fixture, ["/v1/messages"])
    expect(AutoSwitch).toHaveProperty("blockedFencePredicate", expect.any(Function))
    expect(AutoSwitch.blockedFencePredicate(ctx.sessionID)).toBe(reason)
  }))
}

it.instance("classifies unsafe history before dispatching the GPT alternate", () => Effect.gen(function* () {
  const ctx = yield* setup()
  ctx.fixture.enqueue("anthropic", "Prior answer", refusal)
  const first = yield* ctx.submit(submission(ctx.sessionID, claude, "Establish prior history."))
  const text = first.parts.find((part) => part.type === "text")
  if (!text) throw new Error("Expected the fixture's prior text part")
  yield* ctx.sessions.updatePart({ ...text, metadata: { anthropic: { citations: [{ title: "Fixture citation" }] } } })
  const before = yield* ctx.sessions.get(ctx.sessionID)
  const logs: unknown[] = []

  yield* ctx.submit(submission(ctx.sessionID, claude, "Continue with that history.")).pipe(
    Effect.provide(Logger.layer([Logger.make<unknown, void>((options) => { logs.push(options.message) })])),
  )

  expect(ctx.fixture.captured.some((request) => request.wire === "availability")).toBe(true)
  expectPosts(ctx.fixture, ["/v1/messages", "/v1/messages"])
  const after = yield* ctx.sessions.get(ctx.sessionID)
  expect(AutoSwitch.preferred(after)).toEqual(claude)
  expect(AutoSwitch.stored(after)).toEqual(AutoSwitch.stored(before))
  expect(AutoSwitch.blockedFencePredicate(ctx.sessionID)).toBe("history-or-request-projection")
  const fenceLog = logs.find((entry) => Array.isArray(entry) && entry[0] === "auto-switch stopped before alternate")
  expect(fenceLog).toMatchObject(["auto-switch stopped before alternate", {
    gate: "target-request-fence", fencePredicate: "history-or-request-projection", projectionReason: "unsafe-history",
  }])
}))

function expectAnswer(result: SessionV1.WithParts, model: Route, parentID: MessageID, answer: string) {
  expect(result.info).toMatchObject({ role: "assistant", parentID, ...model })
  if (result.info.role === "assistant") expect(result.info.error).toBeUndefined()
  expect(result.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual([answer])
}

function userIDs(messages: readonly SessionV1.WithParts[]) {
  return messages.filter((entry) => entry.info.role === "user").map((entry) => entry.info.id)
}

function expectPosts(fixture: ReturnType<typeof createProviderFixture>, paths: readonly string[]) {
  expect(fixture.unexpected).toEqual([])
  const requests = fixture.captured.filter((request) => request.method === "POST")
  expect(requests.map((request) => request.path)).toEqual([...paths])
  return requests
}

const anthropicMessages = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({
  role: Schema.String,
  content: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
})))

const awaitFreshAdmission = Effect.fnUntraced(function* (sessionID: SessionID) {
  const statuses = yield* SessionStatus.Service
  const idle = yield* pollWithTimeout(statuses.get(sessionID).pipe(
    Effect.map((status) => status.type === "idle" ? Date.now() : undefined),
  ), "Session did not become idle after the alternate completed")
  // Admission must be newer than idle at the engine's millisecond resolution.
  yield* pollWithTimeout(Effect.sync(() => Date.now() > idle ? true : undefined), "Clock did not advance past idle")
})

it.instance("switches the same GPT tool continuation to Claude without repeating the tool or changing the user turn", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("openai", { reasoning: gptReasoning, tool: gptTool }, refusal)
    ctx.fixture.enqueue("anthropic", { text: "Claude completed the original turn" })
    const input = submission(ctx.sessionID, gpt, "Write the fixture todo once and report its result.")
    const events = yield* EventV2Bridge.Service
    const writes: (readonly Todo.Info[])[] = []
    yield* Effect.acquireRelease(events.listen((event) => Effect.sync(() => {
      if (event.type !== Todo.Event.Updated.type) return
      const data = Schema.decodeUnknownSync(Todo.Event.Updated.data)(event.data)
      if (data.sessionID === ctx.sessionID) writes.push(data.todos)
    })), (unlisten) => unlisten)

    const result = yield* ctx.submit(input)

    const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
    const parts = messages.flatMap((entry) => entry.parts)
    expect(parts.filter((part) => part.type === "reasoning")).toMatchObject([{
      text: gptReasoning.text, metadata: { openai: { reasoningEncryptedContent: gptReasoning.encryptedContent } },
    }])
    expect(parts.filter((part) => part.type === "tool")).toMatchObject([{
      tool: gptTool.name, callID: gptTool.id, state: { status: "completed", input: toolInput, output: toolOutput },
    }])
    expect(writes).toEqual([[{ id: 1, ...toolInput.todos[0] }]])
    const [, refused, alternate] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/responses", "/v1/messages"])
    expect(refused?.headers).toMatchObject({ "x-meridian-route-refusal": "1", "x-request-id": expect.stringMatching(uuid) })
    expect(refused?.body).toMatchObject({ model: gpt.modelID, reasoning: { effort: gpt.variant }, input: expect.arrayContaining([
      expect.objectContaining({ type: "function_call_output", call_id: gptTool.id, output: toolOutput }),
    ]) })
    expect(alternate?.body).toMatchObject({ model: claude.modelID, output_config: { effort: claude.variant } })
    const wire = anthropicMessages(alternate?.body.messages)
    expect(wire.map((message) => message.role)).toEqual(["user", "assistant", "user"])
    expect(wire[0].content.find((block) => block.type === "text")).toMatchObject({ text: input.parts[0].text })
    expect(wire[1].content.find((block) => block.type === "tool_use")).toMatchObject({ id: gptTool.id, name: gptTool.name, input: toolInput })
    expect(wire[2].content.find((block) => block.type === "tool_result")).toMatchObject({ tool_use_id: gptTool.id, content: toolOutput })
    expect(JSON.stringify(alternate?.body)).not.toMatch(/matrix-gpt-private-reasoning|matrix-gpt-encrypted-blob/)
    expectAnswer(result, claude, input.messageID, "Claude completed the original turn")
    expect(userIDs(messages)).toEqual([input.messageID])
    const current = yield* ctx.sessions.get(ctx.sessionID)
    expect(AutoSwitch.preferred(current)).toEqual(gpt)
    expect(AutoSwitch.stored(current).episode).toMatchObject({ source: gpt, target: claude, step: 2, turnID: input.messageID, state: "active" })
  }),
)

it.instance("adds a request-only tail to the refused GPT tool continuation, not the Claude replay or history", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("openai", { reasoning: gptReasoning, tool: gptTool }, refusal)
    ctx.fixture.enqueue("anthropic", { text: "Claude completed the original turn" })
    const input = submission(ctx.sessionID, gpt, "Write a todo and report its result.")
    const marker = "request-only matrix reminder"
    const attempts: unknown[] = []
    const result = yield* ctx.submit(input).pipe(Effect.provideService(RequestTail, (attempt) => {
      attempts.push(attempt)
      if (typeof attempt === "object" && attempt !== null && "model" in attempt &&
        typeof attempt.model === "object" && attempt.model !== null && "providerID" in attempt.model &&
        attempt.model.providerID === gpt.providerID) return marker
    }))
    const [first, refused, alternate] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/responses", "/v1/messages"])
    expect(JSON.stringify(first?.body)).not.toContain(marker)
    expect((refused?.body.input as unknown[]).slice(-2)).toMatchObject([
      { type: "function_call_output", call_id: gptTool.id },
      { role: "user", content: [{ type: "input_text", text: `[vibeterm] ${marker}` }] },
    ])
    expect(JSON.stringify(alternate?.body)).not.toContain(marker)
    const stored = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
    const wave = stored.find((row) => row.parts.some((part) => part.type === "tool" && part.callID === gptTool.id))
    expect(attempts).toMatchObject([gpt, gpt, claude].map(({ agent, providerID, modelID }, index) => ({
      agent, model: { providerID, modelID }, sessionID: ctx.sessionID, turnID: input.messageID,
      wave: index ? { messageID: wave?.info.id, toolCallCount: 1, hasPublicText: false } : undefined,
    })))
    expect(JSON.stringify(stored)).not.toContain(marker)
    expectAnswer(result, claude, input.messageID, "Claude completed the original turn")
    const fork = yield* ctx.sessions.fork({ sessionID: ctx.sessionID })
    const forked = yield* ctx.sessions.messages({ sessionID: fork.id })
    expect(forked.flatMap((row) => row.parts)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool", callID: gptTool.id }),
    ]))
    expect(JSON.stringify(forked)).not.toContain(marker)
  }),
)

it.instance("no progress updates, only the final JSON", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const answer = { done: true }
    ctx.fixture.enqueue("openai", { tool: gptTool }, { tool: { name: "StructuredOutput", input: answer, id: "call_final_json" } })
    const input = submission(ctx.sessionID, gpt, "no progress updates, only the final JSON")
    let calls = 0
    const result = yield* ctx.submit({ ...input, format: {
      type: "json_schema",
      schema: { type: "object", properties: { done: { type: "boolean" } }, required: ["done"] },
    } }).pipe(Effect.provideService(RequestTail, () => {
      calls++
      return "give a progress update"
    }))
    const [, continued] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/responses"])
    expect((continued?.body.input as unknown[]).at(-1)).toMatchObject({ type: "function_call_output", call_id: gptTool.id })
    expect(calls).toBe(0)
    expect(result.info).toMatchObject({ structured: answer })
  }),
)

it.instance("dispatches a tool continuation while the tail hook is still waiting", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("openai", { tool: gptTool }, "finished without the tail")
    const input = submission(ctx.sessionID, gpt, "Write the fixture todo once.")
    const pending = Promise.withResolvers<string>()
    let calls = 0
    const result = yield* ctx.submit(input).pipe(
      Effect.provideService(RequestTail, () => ++calls === 2 ? pending.promise : undefined),
      Effect.ensuring(Effect.sync(() => pending.resolve("late request text"))),
    )
    expect(calls).toBe(2)
    const [, continued] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/responses"])
    expect((continued?.body.input as unknown[]).at(-1)).toMatchObject({ type: "function_call_output", call_id: gptTool.id })
    expectAnswer(result, gpt, input.messageID, "finished without the tail")
  }),
)

it.instance("a throwing tail hook leaves the exact tool result at the end of the request", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("openai", { tool: gptTool }, "finished without the tail")
    const input = submission(ctx.sessionID, gpt, "Write the fixture todo once.")
    let calls = 0
    const result = yield* ctx.submit(input).pipe(Effect.provideService(RequestTail, () => {
      calls++
      throw new Error("fixture tail failure")
    }))
    expect(calls).toBe(2)
    const [, continued] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/responses"])
    expect((continued?.body.input as unknown[]).at(-1)).toEqual({
      type: "function_call_output", call_id: gptTool.id, output: toolOutput,
    })
    expectAnswer(result, gpt, input.messageID, "finished without the tail")
  }),
)

it.instance("canceling a turn during the tail hook sends no continuation", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const prompts = yield* SessionPrompt.Service
    ctx.fixture.enqueue("openai", { tool: gptTool })
    const entered = yield* Deferred.make<void>()
    const callback = Promise.withResolvers<string>()
    let observed = 0
    const request = yield* ctx.submit(submission(ctx.sessionID, gpt, "Write the fixture todo once.")).pipe(
      Effect.provideService(RequestTail, () => {
        if (++observed !== 2) return undefined
        Effect.runSync(Deferred.succeed(entered, undefined))
        return callback.promise
      }),
      Effect.forkScoped,
    )
    yield* Deferred.await(entered)
    yield* ctx.run(prompts.cancel(ctx.sessionID))
    callback.resolve("too late after cancellation")
    yield* Fiber.await(request)
    expectPosts(ctx.fixture, ["/v1/responses"])
    expect(JSON.stringify(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))).not.toContain("too late after cancellation")
  }),
)

it.instance("compaction reads the original tool result without the prior request tail", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const marker = "tail before compaction"
    ctx.fixture.enqueue("openai", { tool: gptTool }, "finished the tool turn", "the fixture summary", "after compaction")
    const observer = () => marker
    yield* ctx.submit(submission(ctx.sessionID, gpt, "Write the fixture todo once.")).pipe(
      Effect.provideService(RequestTail, observer),
    )
    yield* awaitFreshAdmission(ctx.sessionID)
    const compaction = yield* SessionCompaction.Service
    yield* ctx.run(compaction.create({ sessionID: ctx.sessionID, agent: gpt.agent, auto: false, model: gpt }))
    yield* ctx.submit(submission(ctx.sessionID, gpt, "Answer after compaction.")).pipe(
      Effect.provideService(RequestTail, observer),
    )
    const [, continuation, summary, after] = expectPosts(ctx.fixture, Array.from({ length: 4 }, () => "/v1/responses"))
    expect(JSON.stringify(continuation?.body.input)).toContain(marker)
    expect(JSON.stringify(summary?.body.input)).toContain("[Tool result]")
    expect(JSON.stringify(summary?.body.input)).toContain("matrix-tool-result")
    expect(JSON.stringify(summary?.body.input)).not.toContain(marker)
    expect(JSON.stringify(after?.body.input)).not.toContain(marker)
  }),
)

codeMode.instance("preserves the exact Code Mode output and counts only the outer call", () =>
  Effect.gen(function* () {
    const fixture = yield* Effect.acquireRelease(Effect.promise(async () => {
      const protocol = new Server({ name: "matrix", version: "1.0.0" }, { capabilities: { tools: {} } })
      let calls = 0
      protocol.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [{ name: "ready", inputSchema: { type: "object" } }],
      }))
      protocol.setRequestHandler(CallToolRequestSchema, async () => {
        calls++
        return { content: [{ type: "text", text: "ready" }] }
      })
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(), enableJsonResponse: true,
      })
      await protocol.connect(transport)
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => transport.handleRequest(request) })
      return { protocol, server, calls: () => calls }
    }), ({ protocol, server }) => Effect.promise(async () => {
      await server.stop(true)
      await protocol.close()
    }))
    const ctx = yield* setup()
    const mcp = yield* MCP.Service
    yield* ctx.run(mcp.add("matrix", { type: "remote", url: fixture.server.url.href, oauth: false }))
    const outer = {
      name: "execute", id: "call_matrix_code_mode",
      input: { code: "const first = await tools.matrix.ready({}); const second = await tools.matrix.ready({}); return first === second ? second : 'mismatch';" },
    }
    ctx.fixture.enqueue("openai", { tool: outer }, "finished after Code Mode")
    const observations: unknown[] = []
    const input = submission(ctx.sessionID, gpt, "Check whether both nested calls are ready.")
    const result = yield* ctx.submit(input).pipe(Effect.provideService(RequestTail, (attempt) => {
      observations.push(attempt)
      return "Code Mode cue"
    }))
    const [, continued] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/responses"])
    expect(fixture.calls()).toBe(2)
    expect((continued?.body.input as unknown[]).slice(-2)).toMatchObject([
      { type: "function_call_output", call_id: outer.id, output: "ready" },
      { role: "user", content: [{ type: "input_text", text: "[vibeterm] Code Mode cue" }] },
    ])
    expect(observations).toMatchObject([{ wave: undefined }, { wave: { toolCallCount: 1, hasPublicText: false } }])
    expectAnswer(result, gpt, input.messageID, "finished after Code Mode")
  }),
)

it.instance("switches a GPT turn to Claude after one of its calls failed", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const read = { name: "read", input: { filePath: "/nonexistent/matrix.txt" }, id: "call_matrix_failed" }
    ctx.fixture.enqueue("openai", { tool: read }, refusal)
    ctx.fixture.enqueue("anthropic", { text: "Claude went on" })
    const input = submission(ctx.sessionID, gpt, "Read the missing file.")
    expectAnswer(yield* ctx.submit(input), claude, input.messageID, "Claude went on")
    const [, , alternate] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/responses", "/v1/messages"])
    const wire = anthropicMessages(alternate?.body.messages)
    expect(wire[1].content.find((block) => block.type === "tool_use")).toMatchObject({ name: read.name, input: read.input })
    expect(JSON.stringify(wire[2].content.find((block) => block.type === "tool_result"))).toMatch(/not found/i)
  }),
)

it.instance("returns to Claude on the next idle prompt with its own tool exchange and none of GPT's reasoning", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("anthropic", { reasoning: claudeReasoning, tool: claudeTool }, "Claude fixture complete", refusal, "Claude returned")
    ctx.fixture.enqueue("openai", { reasoning: gptReasoning, text: "GPT alternate answer" })
    const first = submission(ctx.sessionID, claude, "Run the Claude fixture tool.")
    expectAnswer(yield* ctx.submit(first), claude, first.messageID, "Claude fixture complete")
    const switched = submission(ctx.sessionID, claude, "Use the completed fixture result.")
    expectAnswer(yield* ctx.submit(switched), gpt, switched.messageID, "GPT alternate answer")
    yield* awaitFreshAdmission(ctx.sessionID)
    const next = submission(ctx.sessionID, claude, "Continue with the completed result and prior reply.")

    const result = yield* ctx.submit(next)

    expectAnswer(result, claude, next.messageID, "Claude returned")
    const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
    expect(userIDs(messages)).toEqual([first.messageID, switched.messageID, next.messageID])
    const current = yield* ctx.sessions.get(ctx.sessionID)
    expect(AutoSwitch.preferred(current)).toEqual(claude)
    expect(AutoSwitch.stored(current).episode).toMatchObject({ state: "returned", autoReturnedTurnID: next.messageID })
    expect(messages.flatMap((entry) => entry.parts).filter((part) => part.type === "reasoning")).toMatchObject([
      { text: claudeReasoning.text, metadata: { anthropic: { signature: claudeReasoning.signature } } },
      { text: gptReasoning.text, metadata: { openai: { reasoningEncryptedContent: gptReasoning.encryptedContent } } },
    ])
    const [, , , alternate, returning] = expectPosts(ctx.fixture, ["/v1/messages", "/v1/messages", "/v1/messages", "/v1/responses", "/v1/messages"])
    expect(alternate?.body).toMatchObject({ model: gpt.modelID, reasoning: { effort: gpt.variant }, input: expect.arrayContaining([
      expect.objectContaining({ type: "function_call", name: claudeTool.name, call_id: claudeTool.id, arguments: JSON.stringify(toolInput) }),
      expect.objectContaining({ type: "function_call_output", call_id: claudeTool.id, output: toolOutput }),
    ]) })
    expect(JSON.stringify(alternate?.body)).not.toMatch(/matrix-claude-private-thinking|matrix-claude-signature/)
    expect(returning?.body).toMatchObject({ model: claude.modelID, output_config: { effort: claude.variant } })
    const blocks = anthropicMessages(returning?.body.messages).flatMap((message) => message.content)
    expect(blocks.find((block) => block.type === "tool_use")).toMatchObject({ id: claudeTool.id, name: claudeTool.name, input: toolInput })
    expect(blocks.find((block) => block.type === "tool_result")).toMatchObject({ tool_use_id: claudeTool.id, content: toolOutput })
    expect(blocks.filter((block) => block.type === "text").map((block) => block.text)).toEqual(expect.arrayContaining([
      "GPT alternate answer", next.parts[0].text,
    ]))
    expect(JSON.stringify(returning?.body)).toMatch(secrets.anthropic)
    expect(JSON.stringify(returning?.body)).not.toMatch(secrets.openai)
  }),
)

const directions = [
  { name: "Claude", home: claude, away: gpt, second: { ...gpt, modelID: ModelV2.ID.make("gpt-6.2-astra") }, homeWire: "anthropic", awayWire: "openai" },
  { name: "GPT", home: gpt, away: claude, second: { ...claude, modelID: ModelV2.ID.make("claude-fable-5-2") }, homeWire: "openai", awayWire: "anthropic" },
] as const
const thought = { anthropic: claudeReasoning, openai: gptReasoning } as const
const secrets = { anthropic: /matrix-claude-(?:private|signature)/, openai: /matrix-gpt-(?:private|encrypted)/ } as const
/** What a provider needs to read its own reasoning again. */
const proof = { anthropic: claudeReasoning.signature, openai: gptReasoning.encryptedContent } as const
const paths = { anthropic: "/v1/messages", openai: "/v1/responses" } as const
const todo = { name: gptTool.name, input: toolInput }
const roomy = { compaction: { auto: true, preserve_recent_tokens: 0 } }

// What a pool answers to the request that used up its last account: one did take it, so nothing says it was not sent.
const unproven = { anthropic: { ...refusal, claudeFailure: "missing-proof" }, openai: { ...refusal, omitResponseMarker: true } } as const

for (const [where, home, early] of [["on its own side", claude, false], ["on the side it left early for", gpt, true]] as const) {
  it.instance(`a step that fails ${where} waits as a plugin decides, and is not asked again at once`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: early ? "low" : "out", early: (move) => early && move === "leave" })
    ctx.fixture.enqueue("anthropic", { claudeFailure: "invalid-request" }, "Too early")
    ctx.fixture.enqueue("openai", "Too early")
    yield* ctx.submit(submission(ctx.sessionID, home, "First.")).pipe(
      Effect.provideService(StepDecision, { kind: "wait", reason: "Not now." }))
    expectPosts(ctx.fixture, [paths.anthropic])
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toMatchObject({ source: { client: "step_failed" }, reason: "Not now." })
  }))
}

for (const { name, home, away, homeWire, awayWire } of directions) {
  it.instance(`a ${name} session whose own request used up the last account switches in the same turn`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: "out" })
    ctx.fixture.enqueue(homeWire, { tool: todo }, unproven[homeWire], refusal)
    ctx.fixture.enqueue(awayWire, "Went on there")
    const prompt = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(prompt), away, prompt.messageID, "Went on there")
    const posts = expectPosts(ctx.fixture, [paths[homeWire], paths[homeWire], paths[homeWire], paths[awayWire]])
    // The step is asked again as it was, under a request ID of its own.
    expect(posts[2].body).toEqual(posts[1].body)
    expect(posts[2].headers["x-request-id"]).not.toBe(posts[1].headers["x-request-id"])
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
    const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
    expect(messages.filter((entry) => entry.info.role === "assistant")).toHaveLength(2)
  }))

  it.instance(`a ${name} session refused without proof is answered at home when an account is free again`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: "out" })
    ctx.fixture.enqueue(homeWire, unproven[homeWire], "Answered at home")
    const prompt = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(prompt), home, prompt.messageID, "Answered at home")
    expectPosts(ctx.fixture, [paths[homeWire], paths[homeWire]])
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toBeUndefined()
  }))

  it.instance(`a ${name} session whose first answer on the other side failed comes home once a later one went well`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: "out" })
    ctx.fixture.enqueue(homeWire, refusal, "Back home")
    ctx.fixture.enqueue(awayWire, unproven[awayWire], "Went on there")
    yield* ctx.submit(submission(ctx.sessionID, home, "First."))
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "failed" })
    const second = submission(ctx.sessionID, home, "Second.")
    expectAnswer(yield* ctx.submit({ ...second, unpause: true }), away, second.messageID, "Went on there")
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "active" })
    yield* awaitFreshAdmission(ctx.sessionID)
    const third = submission(ctx.sessionID, home, "Third.")
    expectAnswer(yield* ctx.submit(third), home, third.messageID, "Back home")
  }))

  it.instance(`a ${name} session tries the other side again when it was only busy at the first request`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: "out" })
    ctx.fixture.enqueue(homeWire, refusal)
    ctx.fixture.enqueue(awayWire, { down: true }, { down: true }, "Went on there")
    const prompt = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(prompt), away, prompt.messageID, "Went on there")
    expectPosts(ctx.fixture, [paths[homeWire], paths[awayWire], paths[awayWire], paths[awayWire]])
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "active" })
    expect((yield* ctx.sessions.messages({ sessionID: ctx.sessionID })).filter((entry) => entry.info.role === "assistant")).toHaveLength(1)
  }))

  it.instance(`a ${name} session does not send a step again on the other side once an answer had begun`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: "out" })
    ctx.fixture.enqueue(homeWire, refusal)
    ctx.fixture.enqueue(awayWire, { down: true }, { text: "Half an ans", brokenOff: true }, "Said twice")
    const result = yield* ctx.submit(submission(ctx.sessionID, home, "First."))
    expect(result.info).toMatchObject({ role: "assistant", providerID: away.providerID, error: expect.anything() })
    expectPosts(ctx.fixture, [paths[homeWire], paths[awayWire], paths[awayWire]])
  }))

  for (const from of ["model", "provider", "plugin"] as const) {
    it.instance(`a ${name} session whose ${from} pins an account does not leave early`, () => Effect.gen(function* () {
      const ctx = yield* setup({ homePin: { from, providerID: home.providerID }, early: (move) => move === "leave" })
      ctx.fixture.enqueue(homeWire, "Answered at home")
      ctx.fixture.enqueue(awayWire, "Left the pinned account")
      const prompt = submission(ctx.sessionID, home, "First.")
      expectAnswer(yield* ctx.submit(prompt), home, prompt.messageID, "Answered at home")
      const [post] = expectPosts(ctx.fixture, [paths[homeWire]])
      expect(post.headers["x-meridian-profile"]).toBe("matrix-pin")
      expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toBeUndefined()
    }))

    it.instance(`a ${name} session whose ${from} pins an account is not asked again for proof`, () => Effect.gen(function* () {
      const ctx = yield* setup({ when: "out", homePin: { from, providerID: home.providerID } })
      const refused = homeWire === "openai" ? { ordinaryRefusal: true } : unproven.anthropic
      ctx.fixture.enqueue(homeWire, refused, refused)
      yield* ctx.submit(submission(ctx.sessionID, home, "First."))
      expectPosts(ctx.fixture, [paths[homeWire]])
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeDefined()
    }))
  }

  for (const [rule, offered] of [["allow", true], ["ask", false]] as const) {
    it.instance(`a ${name} session whose agent stays the same ${offered ? "keeps" : "loses"} a task tool set to ${rule} on the other side`, () => Effect.gen(function* () {
      const ctx = yield* setup({ when: "out", agent: { build: { permission: { task: rule } } } })
      ctx.fixture.enqueue(homeWire, refusal)
      ctx.fixture.enqueue(awayWire, "Went on there")
      yield* ctx.submit(submission(ctx.sessionID, home, "First."))
      const [atHome, there] = expectPosts(ctx.fixture, [paths[homeWire], paths[awayWire]])
      const names = (body: Record<string, unknown>) => (body.tools as { name?: string }[]).map((tool) => tool.name)
      expect(names(atHome.body)).toContain("task")
      expect(names(there.body).includes("task")).toBe(offered)
    }))
  }

  it.instance(`a ${name} session cannot start a subtask on the other side that its agent's rules deny`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: "out", agent: { build: { permission: { task: { "*": "allow", explore: "deny" } } } } })
    ctx.fixture.enqueue(homeWire, refusal)
    ctx.fixture.enqueue(awayWire, { tool: { name: "task", input: { description: "Look", prompt: "Look around.", subagent_type: "explore" } } }, "Went on there", "The subtask ran", "The subtask ran")
    yield* ctx.submit(submission(ctx.sessionID, home, "First."))
    const parts = (yield* ctx.sessions.messages({ sessionID: ctx.sessionID })).flatMap((entry) => entry.parts)
    expect(parts.filter((part) => part.type === "tool")).toMatchObject([{ tool: "task", state: { status: "error" } }])
    expect(yield* ctx.sessions.children(ctx.sessionID)).toEqual([])
  }))

  for (const [answer, old] of [["an old reading", { observedAt: 1 }], ["no", false]] as const) {
    it.instance(`a ${name} session asks the other side again when it first answers with ${answer}`, () => Effect.gen(function* () {
      const ctx = yield* setup({ when: "out" })
      ctx.fixture.enqueue(homeWire, refusal)
      ctx.fixture.enqueue("availability", old)
      ctx.fixture.enqueue(awayWire, "Went on there")
      const prompt = submission(ctx.sessionID, home, "First.")
      expectAnswer(yield* ctx.submit(prompt), away, prompt.messageID, "Went on there")
      expect(ctx.fixture.captured.filter((request) => request.wire === "availability")).toHaveLength(2)
    }))
  }

  it.instance(`a ${name} session waits when the other side says no twice`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: "out" })
    ctx.fixture.enqueue(homeWire, refusal)
    ctx.fixture.enqueue("availability", false, false)
    yield* ctx.submit(submission(ctx.sessionID, home, "First."))
    expectPosts(ctx.fixture, [paths[homeWire]])
    expect(ctx.fixture.captured.filter((request) => request.wire === "availability")).toHaveLength(2)
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeDefined()
  }))
}

for (const { name, home, away, homeWire, awayWire } of directions) {
  it.instance(`a parked ${name} session that gets another prompt switches with the one it owes`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: "out" })
    ctx.fixture.enqueue(homeWire, refusal, refusal)
    ctx.fixture.enqueue("availability", false, false)
    yield* ctx.submit(submission(ctx.sessionID, home, "First."))
    const pauses = yield* SessionPause.Service
    expect(yield* pauses.get(ctx.sessionID)).toBeDefined()
    ctx.fixture.enqueue(awayWire, "First answered there", "Second answered there")
    const next = submission(ctx.sessionID, home, "Second.")
    expectAnswer(yield* ctx.submit({ ...next, unpause: true }), away, next.messageID, "Second answered there")
    expectPosts(ctx.fixture, [paths[homeWire], paths[homeWire], paths[awayWire], paths[awayWire]])
    expect(yield* pauses.get(ctx.sessionID)).toBeUndefined()
  }))

  it.instance(`a ${name} session on the other side goes on as an unpause chose while its next request was put together`, () => Effect.gen(function* () {
    const ctx = yield* setup({ when: "out" })
    ctx.fixture.enqueue(homeWire, refusal, "Went on as chosen")
    ctx.fixture.enqueue(awayWire, { tool: todo }, "Went on there")
    const prompts = yield* SessionPrompt.Service
    const chosen = { agent: "plan", model: { providerID: home.providerID, modelID: home.modelID, variant: home.variant } }
    let chose = false
    const first = submission(ctx.sessionID, home, "First.")
    const result = yield* ctx.submit(first).pipe(Effect.provideService(BeforeRequest, (providerID) => Effect.gen(function* () {
      if (chose || providerID !== away.providerID || !ctx.fixture.captured.some((request) => request.wire === awayWire)) return
      chose = true
      yield* ctx.run(prompts.pause({ sessionID: ctx.sessionID }))
      yield* ctx.run(prompts.unpause({ sessionID: ctx.sessionID, selection: chosen })).pipe(Effect.orDie)
    })))
    expect(chose).toBe(true)
    expect(result.info).toMatchObject({ role: "assistant", parentID: first.messageID, agent: "plan", finish: "stop" })
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
  }))

  for (const queuedPrompts of ["next_step", "turn_end"] as const) {
    it.instance(`a ${name} session on the other side goes on when a prompt comes in during its turn (${queuedPrompts})`, () => Effect.gen(function* () {
      const ctx = yield* setup({ when: "out", queuedPrompts })
      ctx.fixture.enqueue(homeWire, refusal)
      ctx.fixture.enqueue(awayWire, { tool: todo }, "Went on there", "And again")
      const prompts = yield* SessionPrompt.Service
      const events = yield* EventV2Bridge.Service
      yield* Effect.acquireRelease(events.listen((event) => event.type === Todo.Event.Updated.type
        ? ctx.run(prompts.prompt({ ...submission(ctx.sessionID, home, "Meanwhile."), noReply: true })).pipe(Effect.orDie, Effect.asVoid)
        : Effect.void), (unlisten) => unlisten)
      const result = yield* ctx.submit(submission(ctx.sessionID, home, "First."))
      expect(result.info).toMatchObject({ role: "assistant", providerID: away.providerID, modelID: away.modelID })
      expect(ctx.fixture.captured.filter((request) => request.method === "POST").map((request) => request.path).slice(0, 3))
        .toEqual([paths[homeWire], paths[awayWire], paths[awayWire]])
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
    }))
  }
}

for (const { name, home, away, second, homeWire, awayWire } of directions) {
  it.instance(`a ${name} session leaves its side early without asking it, and comes back only when told`, () => Effect.gen(function* () {
    const asked: string[] = []
    let answer = { leave: true, return: false }
    const ctx = yield* setup({ early: (move, { compacted }) => {
      asked.push(`${move} ${compacted}`)
      return answer[move]
    } })
    ctx.fixture.enqueue(awayWire, "Early answer", "Still away")
    ctx.fixture.enqueue(homeWire, "Back home")
    const first = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(first), away, first.messageID, "Early answer")
    expectPosts(ctx.fixture, [paths[awayWire]])
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "active", early: true, turnID: first.messageID })
    yield* awaitFreshAdmission(ctx.sessionID)
    const second = submission(ctx.sessionID, home, "Second.")
    expectAnswer(yield* ctx.submit(second), away, second.messageID, "Still away")
    answer = { leave: false, return: true }
    yield* awaitFreshAdmission(ctx.sessionID)
    const third = submission(ctx.sessionID, home, "Third.")
    expectAnswer(yield* ctx.submit(third), home, third.messageID, "Back home")
    expect(AutoSwitch.preferred(yield* ctx.sessions.get(ctx.sessionID))).toEqual(home)
    // Whoever may move is asked again right before the first request there.
    expect(asked).toEqual(["leave true", "leave true", "return false", "return false", "return false"])
  }))

  it.instance(`a ${name} session whose early target refuses is answered on its own side in the same turn`, () => Effect.gen(function* () {
    let leaves = 0
    const ctx = yield* setup({ early: () => ++leaves > 0 })
    ctx.fixture.enqueue(awayWire, refusal)
    ctx.fixture.enqueue(homeWire, "Answered at home")
    const prompt = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(prompt), home, prompt.messageID, "Answered at home")
    expectPosts(ctx.fixture, [paths[awayWire], paths[homeWire]])
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "returned", returnedAt: expect.any(Number) })
    expect(leaves).toBe(2)
  }))

  it.instance(`a ${name} session stays when what let it leave no longer holds at sending, as if it had never left`, () => Effect.gen(function* () {
    let asked = 0
    const ctx = yield* setup({ early: () => ++asked === 1 })
    ctx.fixture.enqueue(homeWire, "Answered at home")
    const prompt = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(prompt), home, prompt.messageID, "Answered at home")
    expectPosts(ctx.fixture, [paths[homeWire]])
    expect(asked).toBe(2)
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toBeUndefined()
  }))

  it.instance(`a ${name} session whose early move was withdrawn may still switch once its own side refuses`, () => Effect.gen(function* () {
    let asked = 0
    const ctx = yield* setup({ early: () => ++asked === 1 })
    ctx.fixture.enqueue(homeWire, refusal)
    ctx.fixture.enqueue(awayWire, "Switched after all")
    const prompt = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(prompt), away, prompt.messageID, "Switched after all")
    expectPosts(ctx.fixture, [paths[homeWire], paths[awayWire]])
  }))

  it.instance(`a ${name} session whose early target cannot take its history waits when its own side refuses too`, () => Effect.gen(function* () {
    const ctx = yield* setup({ second, ...(homeWire === "anthropic" ? { gptInputLimit: 128 } : { claudeInputLimit: 128 }), early: (move) => move === "leave" })
    // Only the second route there is free by then, and it could take the history.
    ctx.fixture.enqueue("availability", true, false)
    ctx.fixture.enqueue(homeWire, refusal)
    yield* ctx.submit(submission(ctx.sessionID, home, "First."))
    expectPosts(ctx.fixture, [paths[homeWire]])
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeDefined()
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toBeUndefined()
  }))

  it.instance(`a ${name} session stopped before its first early request asks again when it goes on`, () => Effect.gen(function* () {
    let leave = true
    const asked: string[] = []
    const atSending = Promise.withResolvers<void>()
    const ctx = yield* setup({ early: (move) => {
      asked.push(move)
      if (!leave || asked.length === 1) return leave
      atSending.resolve()
      return new Promise<boolean>(() => {})
    } })
    ctx.fixture.enqueue(homeWire, "Answered at home")
    const prompts = yield* SessionPrompt.Service
    const running = yield* ctx.submit(submission(ctx.sessionID, home, "First.")).pipe(Effect.forkChild)
    yield* Effect.promise(() => atSending.promise)
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toBeUndefined()
    yield* prompts.cancel(ctx.sessionID)
    yield* Fiber.await(running)
    leave = false
    const next = submission(ctx.sessionID, home, "Second.")
    expectAnswer(yield* ctx.submit(next), home, next.messageID, "Answered at home")
    expect(asked).toEqual(["leave", "leave", "leave"])
    expectPosts(ctx.fixture, [paths[homeWire]])
  }))

  it.instance(`a ${name} session moves early only while every answer it goes by still holds`, () => Effect.gen(function* () {
    // The first answer runs out while the second is being given.
    const lapse = () => {
      let asked = 0
      let until = 0
      return async () => {
        if (++asked === 1) {
          until = Date.now() + 250
          return 250
        }
        while (Date.now() <= until) await Bun.sleep(until - Date.now() + 1)
        return true
      }
    }
    const slow = lapse()
    let early: Early = (move) => move === "leave" && slow()
    const ctx = yield* setup({ early: (move, facts) => early(move, facts) })
    ctx.fixture.enqueue(homeWire, "Answered at home")
    const first = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(first), home, first.messageID, "Answered at home")
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toBeUndefined()

    early = (move) => move === "leave"
    ctx.fixture.enqueue(awayWire, "Left early", "Still away")
    yield* awaitFreshAdmission(ctx.sessionID)
    yield* ctx.submit(submission(ctx.sessionID, home, "Second."))
    const back = lapse()
    early = (move) => move === "return" && back()
    yield* awaitFreshAdmission(ctx.sessionID)
    const third = submission(ctx.sessionID, home, "Third.")
    expectAnswer(yield* ctx.submit(third), away, third.messageID, "Still away")
  }))

  it.instance(`a ${name} session without the strategy low is never asked about`, () => Effect.gen(function* () {
    const asked: string[] = []
    const ctx = yield* setup({ when: "out", early: (move) => asked.push(move) > 0 })
    ctx.fixture.enqueue(homeWire, "Answered at home")
    const prompt = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(prompt), home, prompt.messageID, "Answered at home")
    expect(asked).toEqual([])
  }))

  it.instance(`a ${name} session goes home when its early target stays down, unless its answer had begun`, () => Effect.gen(function* () {
    const ctx = yield* setup({ early: (move) => move === "leave" })
    const down = Array.from({ length: 6 }, () => ({ down: true }))
    ctx.fixture.enqueue(awayWire, ...down)
    ctx.fixture.enqueue(homeWire, "Answered at home")
    const first = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(first), home, first.messageID, "Answered at home")
    expectPosts(ctx.fixture, [...down.map(() => paths[awayWire]), paths[homeWire]])
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "returned", returnedAt: expect.any(Number) })

    ctx.fixture.enqueue(awayWire, { text: "Half an ans", brokenOff: true }, ...down.slice(1))
    yield* awaitFreshAdmission(ctx.sessionID)
    const second = yield* ctx.submit(submission(ctx.sessionID, home, "Second."))
    expect(second.info).toMatchObject({ role: "assistant", providerID: away.providerID, error: expect.anything() })
  }), 30_000)

  it.instance(`a ${name} session away early that its own side then refuses too waits, and a later prompt may switch again`, () => Effect.gen(function* () {
    let leave = true
    const ctx = yield* setup({ second, early: (move) => move === "leave" && leave })
    const pauses = yield* SessionPause.Service
    ctx.fixture.enqueue(awayWire, "Left early", refusal)
    yield* ctx.submit(submission(ctx.sessionID, home, "First."))
    leave = false
    // The standing early move is an older prompt's, so that alone would let this one go away again after a step at home,
    // to the second route there if not to the one that refused.
    ctx.fixture.enqueue(homeWire, { tool: todo }, refusal)
    yield* awaitFreshAdmission(ctx.sessionID)
    yield* ctx.submit(submission(ctx.sessionID, home, "Second."))
    expectPosts(ctx.fixture, [paths[awayWire], paths[awayWire], paths[homeWire], paths[homeWire]])
    expect(yield* pauses.get(ctx.sessionID)).toBeDefined()

    const other = yield* ctx.sessions.create({ title: "Refused at home later", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    leave = true
    ctx.fixture.enqueue(awayWire, refusal, "Away after all")
    ctx.fixture.enqueue(homeWire, "Answered at home", refusal)
    const third = submission(other.id, home, "Third.")
    expectAnswer(yield* ctx.run((yield* SessionPrompt.Service).prompt(third), other.id), home, third.messageID, "Answered at home")
    leave = false
    yield* awaitFreshAdmission(other.id)
    const fourth = submission(other.id, home, "Fourth.")
    expectAnswer(yield* ctx.run((yield* SessionPrompt.Service).prompt(fourth), other.id), away, fourth.messageID, "Away after all")
  }))

  it.instance(`a ${name} session goes home when its early target refuses the request for its size`, () => Effect.gen(function* () {
    const ctx = yield* setup({ early: (move) => move === "leave" })
    ctx.fixture.enqueue(awayWire, { tooLarge: true })
    ctx.fixture.enqueue(homeWire, "Answered at home")
    const prompt = submission(ctx.sessionID, home, "First.")
    expectAnswer(yield* ctx.submit(prompt), home, prompt.messageID, "Answered at home")
    expectPosts(ctx.fixture, [paths[awayWire], paths[homeWire]])
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
  }))

  it.instance(`a ${name} session whose history outgrows its early target is compacted at home and stays there for the turn`, () => Effect.gen(function* () {
    const ctx = yield* setup({ ...roomy, early: (move) => move === "leave" })
    ctx.fixture.enqueue(awayWire, { tool: todo, inputTokens: 250_000 }, "Unexpected second leave")
    ctx.fixture.enqueue(homeWire, "the summary", "Done at home")
    const result = yield* ctx.submit(submission(ctx.sessionID, home, "Run a tool."))
    expect(result.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual(["Done at home"])
    expectPosts(ctx.fixture, [paths[awayWire], paths[homeWire], paths[homeWire]])
    expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
  }))

  for (const [gone, missing] of [
    ["model", { ...away, modelID: ModelV2.ID.make("retired-model") }], ["agent", { ...away, agent: "retired-agent" }],
  ] as const) {
    it.instance(`a ${name} session away early goes home when that ${gone} is gone`, () => Effect.gen(function* () {
      const ctx = yield* setup({ missing })
      ctx.fixture.enqueue(homeWire, "Answered at home", "And again", { tool: todo }, refusal)
      const standThere = Effect.gen(function* () {
        const { revision } = AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID))
        expect(yield* ctx.sessions.updateAutoSwitch({
          sessionID: ctx.sessionID, revision, preference: "inherit", returnPreference: "inherit", current: () => Effect.succeed(true),
          episode: { sessionId: ctx.sessionID, turnID: "msg_0", step: 1, source: home, target: missing, state: "active", returnPending: false, at: 1, early: true },
        })).toBeTruthy()
      })
      yield* ctx.submit(submission(ctx.sessionID, home, "First."))
      yield* standThere
      yield* awaitFreshAdmission(ctx.sessionID)
      const prompt = submission(ctx.sessionID, home, "Second.")
      expectAnswer(yield* ctx.submit(prompt), home, prompt.messageID, "And again")
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
      expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "returned", returnedAt: expect.any(Number) })
      // Nothing was sent there, and still a refusal at home does not take the same turn back to that side.
      yield* standThere
      yield* awaitFreshAdmission(ctx.sessionID)
      yield* ctx.submit(submission(ctx.sessionID, home, "Third."))
      expectPosts(ctx.fixture, Array.from({ length: 4 }, () => paths[homeWire]))
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeDefined()
    }))
  }

  for (const made of [true, false] as const) {
    it.instance(`a ${name} session's cache counts as gone behind a summary ${made ? "that was made" : "only if it was made"}`, () => Effect.gen(function* () {
      const asked: boolean[] = []
      const ctx = yield* setup({ ...roomy, early: (_move, { compacted }) => {
        asked.push(compacted)
        return false
      } })
      ctx.fixture.enqueue(homeWire, "First answer", ...(made ? ["the summary"] : [{ tooLarge: true }, { tooLarge: true }]), "Second answer")
      yield* ctx.submit(submission(ctx.sessionID, home, "First."))
      yield* awaitFreshAdmission(ctx.sessionID)
      const compaction = yield* SessionCompaction.Service
      yield* ctx.run(compaction.create({ sessionID: ctx.sessionID, agent: home.agent, auto: false, model: { providerID: home.providerID, modelID: home.modelID } }))
      const prompt = submission(ctx.sessionID, home, "Second.")
      const answer = yield* ctx.submit(prompt)
      // A summary that was made puts the prompt behind it, under a new ID.
      const moved = MovedPromptAliases.find((yield* ctx.sessions.get(ctx.sessionID)).metadata, prompt.messageID)
      expect(moved !== undefined).toBe(made)
      expectAnswer(answer, home, moved ?? prompt.messageID, "Second answer")
      expect(asked).toEqual(made ? [true, true] : [true])
    }))
  }

  it.instance(`a ${name} session tells the policy when it last sent something and when it came home`, () => Effect.gen(function* () {
    const facts: object[] = []
    let leave = true
    const ctx = yield* setup({ early: (_move, given) => {
      facts.push(given)
      return leave
    } })
    ctx.fixture.enqueue(awayWire, refusal)
    ctx.fixture.enqueue(homeWire, "Answered at home", "Still at home")
    const before = Date.now()
    yield* ctx.submit(submission(ctx.sessionID, home, "First."))
    leave = false
    yield* awaitFreshAdmission(ctx.sessionID)
    yield* ctx.submit(submission(ctx.sessionID, home, "Second."))
    expect(facts[0]).toMatchObject({ compacted: true, returnedAt: undefined })
    const { lastRequestAt, returnedAt, compacted } = facts.at(-1) as { lastRequestAt: number; returnedAt: number; compacted: boolean }
    expect(compacted).toBe(false)
    expect(returnedAt).toBeGreaterThanOrEqual(before)
    expect(lastRequestAt).toBeGreaterThanOrEqual(returnedAt)
  }))

  /** A session whose first turn the other provider answered, waiting for the prompt that takes it back. */
  const switched = (options: Parameters<typeof setup>[0], ...answer: Parameters<ReturnType<typeof createProviderFixture>["enqueue"]>[1][]) =>
    Effect.gen(function* () {
      const ctx = yield* setup(options)
      ctx.fixture.enqueue(homeWire, refusal)
      ctx.fixture.enqueue(awayWire, ...answer)
      yield* ctx.submit(submission(ctx.sessionID, home, "First."))
      yield* awaitFreshAdmission(ctx.sessionID)
      const pause = Effect.gen(function* () {
        return (yield* (yield* SessionPause.Service).get(ctx.sessionID))?.reason
      })
      const posts = () => ctx.fixture.captured.filter((request) => request.method === "POST")
      return { ...ctx, pause, posts }
    })

  it.instance(`a ${name} session goes on away after its own tool calls there`, () => Effect.gen(function* () {
    const missing = { name: "read", input: { filePath: "matrix-missing.txt" }, id: "call_away_failed" }
    const ctx = yield* setup()
    ctx.fixture.enqueue(homeWire, { reasoning: thought[homeWire], tool: { ...todo, id: "call_home" } }, refusal)
    ctx.fixture.enqueue(awayWire,
      { reasoning: thought[awayWire], tool: missing }, { reasoning: thought[awayWire], tool: { ...todo, id: "call_away" } }, "away answer")
    const input = submission(ctx.sessionID, home, "Run some tools.")
    expectAnswer(yield* ctx.submit(input), away, input.messageID, "away answer")
    const posts = ctx.fixture.captured.filter((request) => request.method === "POST")
    expect(posts.map((request) => request.path)).toEqual(
      [paths[homeWire], paths[homeWire], paths[awayWire], paths[awayWire], paths[awayWire]],
    )
    const last = JSON.stringify(posts.at(-1)?.body)
    expect(last).not.toMatch(secrets[homeWire])
    expect(last.split(proof[awayWire])).toHaveLength(3)
    for (const id of ["call_home", "call_away_failed", "call_away"]) expect(last).toContain(id)
    expect(last).toContain("not found")
  }))

  it.instance(`a ${name} session that comes home in the middle of a turn keeps its own steps and what was done away`, () => Effect.gen(function* () {
    const ctx = yield* setup({ oneStepAway: awayWire })
    ctx.fixture.enqueue(homeWire, { reasoning: thought[homeWire], tool: { ...todo, id: "call_home" } }, refusal, "home again")
    ctx.fixture.enqueue(awayWire, { reasoning: thought[awayWire], tool: { ...todo, id: "call_away" } })
    const input = submission(ctx.sessionID, home, "Run some tools.")
    expectAnswer(yield* ctx.submit(input), home, input.messageID, "home again")
    const last = JSON.stringify(ctx.fixture.captured.filter((request) => request.method === "POST").at(-1)?.body)
    expect(last).toMatch(secrets[homeWire])
    expect(last).not.toMatch(secrets[awayWire])
    for (const id of ["call_home", "call_away"]) expect(last).toContain(id)
  }))

  it.instance(`a ${name} session takes an image along`, () => Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue(homeWire, refusal)
    ctx.fixture.enqueue(awayWire, "a pixel")
    const input = submission(ctx.sessionID, home, "Describe this.")
    const image = { type: "file", mime: "image/png", url: `data:image/png;base64,${png}` } as const
    expectAnswer(yield* ctx.submit({ ...input, parts: [...input.parts, image] }), away, input.messageID, "a pixel")
    expect(JSON.stringify(ctx.fixture.captured.at(-1)?.body)).toContain(png)
  }))

  it.instance(`a compacted ${name} session can switch`, () => Effect.gen(function* () {
    const ctx = yield* setup(roomy)
    ctx.fixture.enqueue(homeWire, { tool: todo, inputTokens: 250_000 }, "the summary", "home answer", refusal)
    ctx.fixture.enqueue(awayWire, "away answer")
    yield* ctx.submit(submission(ctx.sessionID, home, "Run a tool."))
    const input = submission(ctx.sessionID, home, "Go on.")
    expectAnswer(yield* ctx.submit(input), away, input.messageID, "away answer")
    expect(JSON.stringify(ctx.fixture.captured.at(-1)?.body)).toContain("the summary")
  }))

  it.instance(`a ${name} session back from a switch runs its tools with its own reasoning only`, () => Effect.gen(function* () {
    const ctx = yield* switched({}, { reasoning: thought[awayWire], text: "away answer" })
    ctx.fixture.enqueue(homeWire, { reasoning: thought[homeWire], tool: todo }, "home again")
    const input = submission(ctx.sessionID, home, "Now run a tool.")
    expectAnswer(yield* ctx.submit(input), home, input.messageID, "home again")
    expect(yield* ctx.pause).toBeUndefined()
    const last = JSON.stringify(ctx.posts().at(-1)?.body)
    expect(last).toContain("away answer")
    expect(last).toMatch(secrets[homeWire])
    expect(last).not.toMatch(secrets[awayWire])
  }))

  it.instance(`a ${name} session back from a switch can be compacted`, () => Effect.gen(function* () {
    const ctx = yield* switched(roomy, { text: "away answer" })
    ctx.fixture.enqueue(homeWire, { tool: todo, inputTokens: 250_000 }, "the summary", "home again")
    const input = submission(ctx.sessionID, home, "Now run a tool.")
    const result = yield* ctx.submit(input)
    expect(result.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual(["home again"])
    expect(yield* ctx.pause).toBeUndefined()
    expect(ctx.posts().map((request) => request.path)).toEqual([
      paths[homeWire], paths[awayWire], paths[homeWire], paths[homeWire], paths[homeWire],
    ])
    expect(JSON.stringify(ctx.posts().at(-1)?.body)).toContain("the summary")
  }))

  for (const then of ["", " and prompted"] as const) {
    it.instance(`a ${name} session compacted by hand${then} while away comes back for it`, () => Effect.gen(function* () {
      const ctx = yield* switched(roomy, { reasoning: thought[awayWire], text: "away answer" })
      ctx.fixture.enqueue(homeWire, "the summary", "home again")
      const compaction = yield* SessionCompaction.Service
      const prompts = yield* SessionPrompt.Service
      yield* ctx.run(compaction.create({ sessionID: ctx.sessionID, agent: home.agent, auto: false, model: { providerID: home.providerID, modelID: home.modelID } }))
      if (then) yield* ctx.submit(submission(ctx.sessionID, home, "Go on."))
      else yield* ctx.run(prompts.loop({ sessionID: ctx.sessionID }))
      expect(yield* ctx.pause).toBeUndefined()
      expect(ctx.posts().map((request) => request.path)).toEqual(
        [paths[homeWire], paths[awayWire], paths[homeWire], ...(then ? [paths[homeWire]] : [])],
      )
      const request = JSON.stringify(ctx.posts()[2]?.body)
      expect(request).toContain("away answer")
      expect(request).not.toMatch(secrets[awayWire])
      expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "returned" })
    }))
  }

  it.instance(`a ${name} session too large to come back as it is comes back and is compacted first`, () => Effect.gen(function* () {
    const ctx = yield* switched(roomy, { text: "away answer", inputTokens: 250_000 })
    expect(yield* ctx.pause).toBeUndefined()
    expect(ctx.posts()).toHaveLength(2)

    ctx.fixture.enqueue(homeWire, "the summary", "home again")
    const result = yield* ctx.submit(submission(ctx.sessionID, home, "Go on."))
    expect(result.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual(["home again"])
    expect(yield* ctx.pause).toBeUndefined()
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "returned" })
    expect(ctx.posts().slice(2).map((request) => request.path)).toEqual([paths[homeWire], paths[homeWire]])
    expect(JSON.stringify(ctx.posts().at(-1)?.body)).toContain("Go on.")
  }))

  for (const [when, replies, cause] of [
    ["fills the context with a tool call", [{ tool: todo, inputTokens: 250_000 }], "will not fit"],
    ["is refused as too large after a tool call", [{ tool: todo }, { tooLarge: true }], "too large"],
  ] as const) {
    it.instance(`a ${name} session that ${when} away says so instead of ending its turn`, () => Effect.gen(function* () {
      const ctx = yield* switched(roomy, ...replies)
      expect(yield* ctx.pause).toContain(cause)
      expect(ctx.posts()).toHaveLength(1 + replies.length)
      expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "active" })

      yield* awaitFreshAdmission(ctx.sessionID)
      ctx.fixture.enqueue(homeWire, ...(cause === "will not fit" ? ["the summary"] : []), "home again")
      const result = yield* ctx.submit({ ...submission(ctx.sessionID, home, "Go on."), unpause: true })
      expect(result.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual(["home again"])
      expect(ctx.posts().at(-1)?.path).toBe(paths[homeWire])
      expect(yield* ctx.pause).toBeUndefined()
    }))
  }

  for (const [also, decision] of [["", undefined], [", whatever a plugin would do", { kind: "wait", reason: "Not now." }]] as const)
  it.instance(`a ${name} session waits at home when the first request away is refused as too large${also}`, () => Effect.gen(function* () {
    const ctx = yield* switched(roomy, { tooLarge: true }).pipe(Effect.provideService(StepDecision, decision))
    const pauses = yield* SessionPause.Service
    expect(yield* pauses.get(ctx.sessionID)).toMatchObject({
      reason: expect.stringContaining("too large"),
      error: { code: "no_routable_account", model: { providerID: home.providerID, modelID: home.modelID } },
    })
    expect(ctx.posts()).toHaveLength(2)
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "returned" })
    expect((yield* ctx.sessions.messages({ sessionID: ctx.sessionID })).filter(({ info }) => info.role === "assistant")).toEqual([])

    // The parked prompt is answered first.
    ctx.fixture.enqueue(homeWire, "first answered", "home again")
    const next = submission(ctx.sessionID, home, "Go on.")
    expectAnswer(yield* ctx.submit({ ...next, unpause: true }), home, next.messageID, "home again")
  }))

  it.instance(`a ${name} session whose return failed tries again after a turn that paused away`, () => Effect.gen(function* () {
    const ctx = yield* switched(roomy, "away answer")
    ctx.fixture.enqueue(homeWire, refusal)
    ctx.fixture.enqueue(awayWire, { tool: todo, inputTokens: 250_000 })
    const stopped = yield* ctx.submit(submission(ctx.sessionID, home, "Second."))
    expect(yield* ctx.pause).toContain("will not fit")
    // A parent that waits for this session must not take the step for its answer.
    expect(BackgroundTask.outcome(stopped)).toEqual({ state: "error", text: "Stopped before it was finished" })
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ returnCooldown: true })

    yield* awaitFreshAdmission(ctx.sessionID)
    yield* ctx.submit({ ...submission(ctx.sessionID, home, "Third."), unpause: true })
    expect(yield* ctx.pause).toContain("will not fit")
    expect(ctx.posts()).toHaveLength(4)

    yield* awaitFreshAdmission(ctx.sessionID)
    ctx.fixture.enqueue(homeWire, "the summary", "home again")
    const result = yield* ctx.submit({ ...submission(ctx.sessionID, home, "Fourth."), unpause: true })
    expect(result.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual(["home again"])
    expect(yield* ctx.pause).toBeUndefined()
  }))

  it.instance(`a ${name} session back from a switch sends the same from an engine that doesn't own it`, () => Effect.gen(function* () {
    const ctx = yield* switched({}, { reasoning: thought[awayWire], text: "away answer" })
    ctx.fixture.enqueue(homeWire, "home again", "elsewhere")
    yield* ctx.submit(submission(ctx.sessionID, home, "Second."))
    const prompts = yield* SessionPrompt.Service
    yield* ctx.run(prompts.prompt(submission(ctx.sessionID, home, "Third.")), SessionID.make("ses_other"))
    const last = JSON.stringify(ctx.posts().at(-1)?.body)
    expect(last).toContain("away answer")
    expect(last).not.toMatch(secrets[awayWire])
  }))

  it.instance(`a ${name} session back from a switch sends what it would have sent without one, but for the steps made away`, () => Effect.gen(function* () {
    const first = { reasoning: thought[homeWire], tool: { ...todo, id: "call_before" } }
    const last = { reasoning: thought[homeWire], tool: { ...todo, id: "call_after" } }
    const prompts = ["Run a tool.", "Answer this.", "Run another tool."]
    const ctx = yield* setup()
    const { id: stays } = yield* ctx.sessions.create({ title: "Never switched", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    const run = Effect.fnUntraced(function* (sessionID: SessionID, away: boolean) {
      ctx.fixture.enqueue(homeWire, first, "before", ...(away ? [refusal] : ["the middle answer"]), last, "after")
      if (away) ctx.fixture.enqueue(awayWire, { reasoning: thought[awayWire], text: "the middle answer" })
      for (const text of prompts) {
        yield* ctx.submit(submission(sessionID, home, text))
        yield* awaitFreshAdmission(sessionID)
      }
      const post = ctx.fixture.captured.filter((request) => request.method === "POST").at(-1)
      expect(post?.path).toBe(paths[homeWire])
      const { messages, input, ...rest } = JSON.parse(JSON.stringify(post?.body).replaceAll(sessionID, "session"))
      const entries: unknown[] = messages ?? input
      return { entries: entries.filter((entry) => !JSON.stringify(entry).includes("the middle answer")), count: entries.length, rest }
    })
    const [stayed, returned] = [yield* run(stays, false), yield* run(ctx.sessionID, true)]
    expect(stayed.count).toBe(stayed.entries.length + 1)
    expect(JSON.stringify(stayed.entries)).toMatch(secrets[homeWire])
    expect(returned).toEqual(stayed)
  }))

  it.instance(`a ${name} session back from a switch can switch again`, () => Effect.gen(function* () {
    const ctx = yield* switched({}, { reasoning: thought[awayWire], text: "away answer" })
    ctx.fixture.enqueue(homeWire, { reasoning: thought[homeWire], text: "home again" }, refusal)
    ctx.fixture.enqueue(awayWire, "away again")
    yield* ctx.submit(submission(ctx.sessionID, home, "Second."))
    yield* awaitFreshAdmission(ctx.sessionID)
    const input = submission(ctx.sessionID, home, "Third.")
    expectAnswer(yield* ctx.submit(input), away, input.messageID, "away again")
    const last = JSON.stringify(ctx.posts().at(-1)?.body)
    expect(last).toContain("home again")
    expect(last).not.toMatch(secrets[homeWire])
    expect(AutoSwitch.stored(yield* ctx.sessions.get(ctx.sessionID)).episode).toMatchObject({ state: "active", turnID: input.messageID })
  }))
}

for (const { name, home, homeWire, awayWire } of directions) {
  it.instance(`Claude gets the whole history again after steps of the other provider, with a ${name} session`, () => Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue(homeWire, "one", refusal, { tool: todo }, "three", refusal)
    ctx.fixture.enqueue(awayWire, "two", "four")
    for (const text of ["First.", "Second.", "Third.", "Fourth."]) {
      yield* ctx.submit(submission(ctx.sessionID, home, text))
      yield* awaitFreshAdmission(ctx.sessionID)
    }
    const resets = (wire: string) => ctx.fixture.captured.filter((request) => request.wire === wire)
      .map((request) => request.headers["x-meridian-system-prompt-reset"])
    // Only the first request to Claude behind a step of GPT asks for it: Meridian would answer from its own copy, which
    // lacks that step.
    expect(resets("anthropic")).toEqual(home === claude ? [undefined, undefined, "1", undefined, undefined] : ["1", "1"])
    expect(resets("openai").filter(Boolean)).toEqual([])
  }))
}

// Claude is not sent what GPT thought, so it misses nothing of a step that did only that.
for (const [name, reply, reset] of [["", "two", "1"], [" unless GPT only thought", { reasoning: gptReasoning }, undefined]] as const) {
  it.instance(`Claude gets the whole history again when a person comes back to it from GPT${name}`, () => Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("anthropic", "one", "three", "four")
    ctx.fixture.enqueue("openai", reply)
    for (const model of [claude, gpt, claude, claude]) yield* ctx.submit(submission(ctx.sessionID, model, "Go on."))
    expect(expectPosts(ctx.fixture, ["/v1/messages", "/v1/responses", "/v1/messages", "/v1/messages"])
      .map((request) => request?.headers["x-meridian-system-prompt-reset"])).toEqual([undefined, undefined, reset, undefined])
  }))
}

for (const variant of [undefined, "default"]) {
  it.instance(`a Claude session with ${variant ?? "no"} effort switches as one with medium and comes back without one`, () => Effect.gen(function* () {
    const efforts = new Set<string | null | undefined>()
    const ctx = yield* setup({ observePreference: (_, __, effort) => efforts.add(effort) })
    ctx.fixture.enqueue("anthropic", refusal, "home again")
    ctx.fixture.enqueue("openai", "away answer")
    const model = { providerID: claude.providerID, modelID: claude.modelID }
    const prompt = (text: string) => ({ ...submission(ctx.sessionID, claude, text), model, variant })
    const first = prompt("First.")
    expectAnswer(yield* ctx.submit(first), gpt, first.messageID, "away answer")
    yield* awaitFreshAdmission(ctx.sessionID)
    const second = prompt("Second.")
    const result = yield* ctx.submit(second)
    expect(result.info).toMatchObject({ parentID: second.messageID, providerID: claude.providerID })
    expect(result.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual(["home again"])

    expect([...efforts]).toEqual(["medium"])
    expect(ctx.fixture.captured.filter((request) => request.wire === "availability").map((request) => request.query)).toEqual([
      { provider: "chatgpt", model: gpt.modelID, variant: gpt.variant }, { provider: "claude", model: claude.modelID, variant: "medium" },
    ])
    const [before, , after] = expectPosts(ctx.fixture, ["/v1/messages", "/v1/responses", "/v1/messages"])
    for (const request of [before, after]) expect(JSON.stringify(request?.body)).not.toContain('"effort"')
    expect((yield* ctx.sessions.get(ctx.sessionID)).model?.variant ?? "default").toBe("default")
  }))
}

it.instance("a Claude session with manual thinking leaves it out until the turn that ran a tool away is over", () => Effect.gen(function* () {
  const older = { ...claude, modelID: ModelV2.ID.make("claude-opus-4-5") }
  const ctx = yield* setup({ manualThinking: true, oneStepAway: "openai", routes: { source: gpt, target: older } })
  const tool = (id: string) => ({ tool: { ...todo, id } })
  ctx.fixture.enqueue("anthropic", refusal, tool("toolu_home"), "home again", tool("toolu_next"), "next answer")
  ctx.fixture.enqueue("openai", { reasoning: gptReasoning, tool: todo })
  yield* ctx.submit(submission(ctx.sessionID, older, "Run a tool."))
  yield* ctx.submit(submission(ctx.sessionID, older, "Run another one."))

  const home = ctx.fixture.captured.filter((request) => request.wire === "anthropic")
  // The second turn is the session's own, also where it called its tool without thinking.
  expect(home.map((request) => (request.body.thinking as { type?: string } | undefined)?.type))
    .toEqual(["enabled", undefined, undefined, "enabled", "enabled"])
}))

it.instance("keeps a standing sticky alternate separate from a different one-turn profile", () => Effect.gen(function* () {
  const ctx = yield* setup()
  ctx.fixture.enqueue("openai", refusal, "Temporary GPT answer")
  ctx.fixture.enqueue("anthropic", "Standing alternate answer", "Standing alternate again")
  const first = submission(ctx.sessionID, gptMax, "Establish the standing alternate.")
  expectAnswer(yield* ctx.submit(first), claude, first.messageID, "Standing alternate answer")
  const before = yield* ctx.sessions.get(ctx.sessionID)
  const episode = AutoSwitch.stored(before).episode
  expect(episode).toMatchObject({ state: "active", source: gptMax, target: claude })

  const once = submission(ctx.sessionID, gptMax, "Use GPT with a different effort this time.")
  expectAnswer(yield* ctx.submit({ ...once, promptOptions: { variant: gpt.variant } }), gpt, once.messageID, "Temporary GPT answer")

  const after = yield* ctx.sessions.get(ctx.sessionID)
  expect(AutoSwitch.preferred(after)).toEqual(gptMax)
  expect(AutoSwitch.stored(after).episode).toEqual(episode)

  const next = submission(ctx.sessionID, gptMax, "Back to the session's route.")
  expectAnswer(yield* ctx.submit({ ...next, promptOptions: { autoReturn: "off" } }), claude, next.messageID, "Standing alternate again")
  expectPosts(ctx.fixture, ["/v1/responses", "/v1/messages", "/v1/responses", "/v1/messages"])
}))

it.instance("returns to the exact preferred GPT Sol max wire after a Claude alternate and a fresh idle prompt", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("openai", refusal, "GPT max returned")
    ctx.fixture.enqueue("anthropic", "Claude alternate answer")
    const first = submission(ctx.sessionID, gptMax, "Start on GPT Sol max.")
    expectAnswer(yield* ctx.submit(first), claude, first.messageID, "Claude alternate answer")
    yield* awaitFreshAdmission(ctx.sessionID)
    const next = submission(ctx.sessionID, gptMax, "Continue on the original route.")

    const result = yield* ctx.submit(next)

    expectAnswer(result, gptMax, next.messageID, "GPT max returned")
    const current = yield* ctx.sessions.get(ctx.sessionID)
    expect(AutoSwitch.preferred(current)).toEqual(gptMax)
    expect(AutoSwitch.stored(current).episode).toMatchObject({ source: gptMax, target: claude, state: "returned", autoReturnedTurnID: next.messageID })
    const [source, , returning] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/messages", "/v1/responses"])
    for (const request of [source, returning]) {
      expect(request?.body).toMatchObject({ model: gptMax.modelID, reasoning: { effort: "max" } })
    }
    expect(ctx.fixture.captured.filter((request) => request.wire === "availability").map((request) => request.query)).toEqual([
      { provider: "claude", model: claude.modelID, variant: claude.variant },
      { provider: "chatgpt", model: gptMax.modelID, variant: "max" },
    ])
  }),
)

it.instance("preserves a supported inline PNG on the GPT-to-Claude replacement wire", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    ctx.fixture.enqueue("openai", refusal)
    ctx.fixture.enqueue("anthropic", "Claude handled the image turn")
    const input = submission(ctx.sessionID, gpt, "Describe this pixel.")
    const image = { type: "file", mime: "image/png", url: `data:image/png;base64,${png}` } as const

    const result = yield* ctx.submit({ ...input, parts: [...input.parts, image] })

    const [source, alternate] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/messages"])
    expect(source?.body).toMatchObject({ input: expect.arrayContaining([
      expect.objectContaining({ role: "user", content: expect.arrayContaining([expect.objectContaining({ type: "input_image", image_url: image.url })]) }),
    ]) })
    const wire = anthropicMessages(alternate?.body.messages)
    expect(wire.map((message) => message.role)).toEqual(["user"])
    expect(wire[0].content).toMatchObject([
      { type: "text", text: input.parts[0].text }, { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
    ])
    expectAnswer(result, claude, input.messageID, "Claude handled the image turn")
  }),
)

for (const [sourceID, sourceEffort, targetID, targetEffort] of reverseFamilies) {
  it.instance(`switches ${sourceID} to the approved ${targetID} effort and returns to its exact saved GPT route`, () =>
    Effect.gen(function* () {
      const source = { ...gpt, modelID: ModelV2.ID.make(sourceID), variant: sourceEffort }
      const target = { ...claude, modelID: ModelV2.ID.make(targetID), variant: targetEffort }
      const ctx = yield* setup({ routes: { source, target } })
      ctx.fixture.enqueue("openai", refusal, "GPT preferred returned")
      ctx.fixture.enqueue("anthropic", "Claude alternate completed")
      const first = submission(ctx.sessionID, source, "Continue using the approved alternate if needed.")

      expectAnswer(yield* ctx.submit(first), target, first.messageID, "Claude alternate completed")
      yield* awaitFreshAdmission(ctx.sessionID)
      const next = submission(ctx.sessionID, source, "Continue on the saved route.")
      expectAnswer(yield* ctx.submit(next), source, next.messageID, "GPT preferred returned")

      const [original, alternate, returning] = expectPosts(ctx.fixture, ["/v1/responses", "/v1/messages", "/v1/responses"])
      expect(original?.body).toMatchObject({ model: sourceID, reasoning: { effort: sourceEffort } })
      expect(alternate?.body).toMatchObject({ model: targetID, output_config: { effort: targetEffort } })
      expect(returning?.body).toMatchObject({ model: sourceID, reasoning: { effort: sourceEffort } })
      expect(ctx.fixture.captured.filter((request) => request.wire === "availability").map((request) => request.query)).toEqual([
        { provider: "claude", model: targetID, variant: targetEffort },
        { provider: "chatgpt", model: sourceID, variant: sourceEffort },
      ])
      expect(userIDs(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))).toEqual([first.messageID, next.messageID])
      expect(AutoSwitch.preferred(yield* ctx.sessions.get(ctx.sessionID))).toEqual(source)
    }),
  )
}

it.instance("parks a Luna refusal when Haiku lacks the approved explicit effort", () =>
  Effect.gen(function* () {
    const source = { ...gpt, modelID: ModelV2.ID.make("gpt-6-luna"), variant: "low" }
    const target = { ...claude, modelID: ModelV2.ID.make("claude-haiku-5-5"), variant: "low" }
    const ctx = yield* setup({ routes: { source, target }, disableClaudeEffort: true })
    ctx.fixture.enqueue("openai", refusal)

    const input = submission(ctx.sessionID, source, "Use only approved effort.")
    yield* ctx.submit(input)

    expectPosts(ctx.fixture, ["/v1/responses"])
    expect(ctx.fixture.captured.filter((request) => request.wire === "availability")).toEqual([])
    const pauses = yield* SessionPause.Service
    const pause = yield* pauses.get(ctx.sessionID)
    expect(pause?.error).toMatchObject({ code: "no_routable_account", model: {
      providerID: source.providerID, modelID: source.modelID,
    }, retryMessageID: input.messageID })
    // Only a parked child can be resubmitted, so a root session keeps no proof for it.
    expect(pause?.error?.resubmissionEvidence).toBeUndefined()
    const evidence = { kind: "first-step-no-effects", refusedAssistantID: MessageID.ascending(), retryUserID: input.messageID }
    const reads = (retryUserID: string) =>
      SessionPause.read({ pause: { ...pause, error: { ...pause?.error, resubmissionEvidence: { ...evidence, retryUserID } } } })?.error
    expect(reads(input.messageID)?.resubmissionEvidence).toMatchObject(evidence)
    const mismatched = reads(MessageID.ascending())
    expect(mismatched?.retryMessageID).toBe(input.messageID)
    expect(mismatched?.resubmissionEvidence).toBeUndefined()
  }),
)

// The proof lets a parked child's step be sent again, so a child whose tool already ran must have none.
for (const afterTool of [false, true]) {
  it.instance(`a parked child ${afterTool ? "has no resubmission proof after a tool step" : "that did nothing yet has resubmission proof"}`, () =>
    Effect.gen(function* () {
      const source = { ...gpt, modelID: ModelV2.ID.make("gpt-6-luna"), variant: "low" }
      const target = { ...claude, modelID: ModelV2.ID.make("claude-haiku-5-5"), variant: "low" }
      const ctx = yield* setup({ routes: { source, target }, disableClaudeEffort: true, child: true })
      ctx.fixture.enqueue("openai", ...(afterTool ? [{ tool: gptTool }] : []), refusal)

      const input = submission(ctx.sessionID, source, "Write the fixture todo and report its result.")
      yield* ctx.submit(input).pipe(Effect.forkChild)

      const pauses = yield* SessionPause.Service
      const pause = yield* pollWithTimeout(
        pauses.get(ctx.sessionID).pipe(Effect.map((pause) => (pause?.state === "paused" ? pause : undefined))),
        "the child did not park at its refused step", "10 seconds")
      expectPosts(ctx.fixture, afterTool ? ["/v1/responses", "/v1/responses"] : ["/v1/responses"])
      expect(pause.error).toMatchObject({ code: "no_routable_account", retryMessageID: input.messageID })
      if (afterTool) expect(pause.error?.resubmissionEvidence).toBeUndefined()
      else expect(pause.error?.resubmissionEvidence).toMatchObject({ kind: "first-step-no-effects", retryUserID: input.messageID })
    }),
  )
}

for (const [source, target] of [[gpt, claude], [claude, gpt]] as const) {
  it.instance(`takes a long history along to ${target.providerID}`, () => Effect.gen(function* () {
    const ctx = yield* setup()
    const long = "A long answer. ".repeat(20_000)
    const [from, to] = source === gpt ? ["openai", "anthropic"] as const : ["anthropic", "openai"] as const
    ctx.fixture.enqueue(from, long, refusal)
    ctx.fixture.enqueue(to, "Went on from it")
    yield* ctx.submit(submission(ctx.sessionID, source, "Write a long answer."))
    const next = submission(ctx.sessionID, source, "Go on.")

    expectAnswer(yield* ctx.submit(next), target, next.messageID, "Went on from it")
    expect(JSON.stringify(ctx.fixture.captured.at(-1)?.body)).toContain(long)
  }))
}

for (const cause of ["unsupported-output", "context-budget", "missing response marker", "profile pin"] as const) {
  it.instance(`parks for ${cause} without sending an alternate request`, () =>
    Effect.gen(function* () {
      const pinnedProfile = cause === "profile pin" ? "matrix-profile" : undefined
      const ctx = yield* setup({ claudeInputLimit: cause === "context-budget" ? 128 : undefined, pinnedProfile })
      const refused = { ...refusal, omitResponseMarker: cause === "missing response marker", ordinaryRefusal: pinnedProfile !== undefined }
      ctx.fixture.enqueue("openai", refused, refused)
      const input = submission(ctx.sessionID, gpt, "Return an answer without changing the requirements.")
      const format = cause === "unsupported-output"
        ? new SessionV1.OutputFormatJsonSchema({ type: "json_schema", schema: { type: "object", properties: { answer: { type: "number" } }, required: ["answer"] }, retryCount: 0 })
        : undefined

      yield* ctx.submit({ ...input, format })

      // Without the marker it is asked once more, in case the proof comes then; a pinned request never gets one.
      const source = expectPosts(ctx.fixture, cause === "missing response marker" ? ["/v1/responses", "/v1/responses"] : ["/v1/responses"]).at(-1)
      const pauses = yield* SessionPause.Service
      const pause = yield* pauses.get(ctx.sessionID)
      expect(pause?.error).toMatchObject({
        code: "no_routable_account", model: { providerID: gpt.providerID, modelID: gpt.modelID },
      })
      if (pinnedProfile) {
        expect(source?.headers["x-meridian-profile"]).toBe(pinnedProfile)
        expect(source?.headers["x-meridian-route-refusal"]).toBeUndefined()
        // A pinned request still carries an id for Meridian's telemetry; only the refusal marker is withheld.
        expect(source?.headers["x-request-id"]).toEqual(expect.stringMatching(uuid))
      } else {
        expect(pause?.error?.request_id).toEqual(expect.stringMatching(uuid))
        expect(source?.headers["x-request-id"]).toBe(pause?.error?.request_id)
      }
      if (cause === "missing response marker" || pinnedProfile) {
        expect(pause?.error?.resubmissionEvidence).toBeUndefined()
        expect(ctx.fixture.captured.filter((request) => request.wire === "availability")).toEqual([])
        expect(pause?.reason).not.toContain("Claude")
        return
      }
      expect(pause?.reason).toContain(cause === "context-budget" ? "too large" : cause)
    }),
  )
}
