import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import path from "path"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Session } from "@/session/session"
import { SessionPrompt } from "../../src/session/prompt"
import { MessageID } from "../../src/session/schema"
import { SessionSummary } from "../../src/session/summary"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const summary = Layer.succeed(SessionSummary.Service, SessionSummary.Service.of({
  summarize: () => Effect.void, diff: () => Effect.succeed([]), computeDiff: () => Effect.succeed([]),
}))
const it = testEffect(LayerNode.compile(
  LayerNode.group([SessionPrompt.node, Session.node, SessionProjector.node, FSUtil.node, Database.node]),
  [[SessionSummary.node, summary], [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true })]],
))

const HEPHAESTUS = "Hephaestus - Deep Agent"
const SISYPHUS = "Sisyphus - ultraworker"
const route = (value: string) => {
  const slash = value.indexOf("/")
  return { providerID: ProviderV2.ID.make(value.slice(0, slash)), modelID: ModelV2.ID.make(value.slice(slash + 1)) }
}

/** A session set to `agent` and `model`, and what a prompt to it is stored with. */
const admit = Effect.fnUntraced(function* (
  session: { agent: string; model: string; metadata?: (id: string) => Record<string, unknown> },
  prompt: { agent?: string; model?: string; text?: string; ignored?: true; promptOptions?: SessionV1.PromptOptions; times?: number },
) {
  const { directory } = yield* TestInstance
  const fs = yield* FSUtil.Service
  const model = (id: string) => [id, {
    id, name: id, attachment: false, reasoning: true, temperature: false, tool_call: true, release_date: "2025-01-01",
    limit: { context: 100_000, output: 10_000 }, cost: { input: 0, output: 0 }, options: {}, variants: { high: {}, xhigh: {} },
  }] as const
  const provider = (id: string, ...models: string[]) => [id, {
    name: id, id, env: [], npm: "@ai-sdk/openai-compatible", models: Object.fromEntries(models.map(model)),
    options: { apiKey: "test-key", baseURL: "http://127.0.0.1:1/v1" },
  }] as const
  yield* fs.writeWithDirs(path.join(directory, "opencode.json"), JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: Object.fromEntries([
      provider("openai", "gpt-6.3-sol", "gpt-6.2-sol"), provider("anthropic", "claude-opus-5-6", "claude-opus-5-5"),
      provider("anthropic-cybersec", "claude-opus-5-5"),
    ]),
    agent: {
      [HEPHAESTUS]: { mode: "primary", model: "openai/gpt-6.3-sol", variant: "xhigh" },
      [SISYPHUS]: { mode: "primary", model: "anthropic/claude-opus-5-6", variant: "high" },
    },
  }))
  const sessions = yield* Session.Service
  const { id: sessionID } = yield* sessions.create({ title: "Company" })
  const own = route(session.model)
  yield* sessions.setAgentModel({ sessionID, agent: session.agent, model: { id: own.modelID, providerID: own.providerID, variant: "default" }, time: Date.now() })
  if (session.metadata) yield* sessions.setMetadata({ sessionID, metadata: session.metadata(sessionID) })
  const messageID = MessageID.ascending()
  const service = yield* SessionPrompt.Service
  for (let sent = 0; sent < (prompt.times ?? 1); sent++) yield* service.prompt({
    sessionID, messageID, noReply: true, ...(prompt.agent && { agent: prompt.agent }), ...(prompt.model && { model: route(prompt.model) }),
    ...(prompt.promptOptions && { promptOptions: prompt.promptOptions }),
    parts: [{ type: "text", text: prompt.text ?? "go on", ...(prompt.ignored && { ignored: true }) }],
  })
  const messages = yield* sessions.messages({ sessionID })
  const stored = messages.find(({ info }) => info.id === messageID)?.info
  if (stored?.role !== "user") throw new Error("the prompt was not stored")
  const row = yield* sessions.get(sessionID)
  return {
    ran: `${stored.agent} on ${stored.model.providerID}/${stored.model.modelID}#${stored.model.variant ?? ""}`,
    session: `${row.agent} on ${row.model?.providerID}/${row.model?.id}`,
    chosen: stored.profileChosen === true,
    lines: messages.flatMap(({ info, parts }) => info.id === messageID ? [] : parts.flatMap((part) => part.type === "text" && part.ignored ? [part.text] : [])),
  }
})

it.instance("Hephaestus on a Claude model the session was still set to goes to its own model, says so, and stays there", () =>
  Effect.gen(function* () {
    expect(yield* admit({ agent: HEPHAESTUS, model: "anthropic/claude-opus-5-6" }, { agent: HEPHAESTUS, model: "anthropic/claude-opus-5-6" })).toEqual({
      ran: `${HEPHAESTUS} on openai/gpt-6.3-sol#xhigh`, session: `${HEPHAESTUS} on openai/gpt-6.3-sol`, chosen: false,
      lines: [`Went on with gpt-6.3-sol on openai (xhigh): ${HEPHAESTUS} does not run on claude-opus-5-6, which this session was still set to.`],
    })
  }), { git: true }, 30_000)

it.instance("a prompt that comes twice under one ID stays corrected, with one line", () =>
  Effect.gen(function* () {
    const twice = yield* admit({ agent: HEPHAESTUS, model: "anthropic/claude-opus-5-6" }, { agent: HEPHAESTUS, model: "anthropic/claude-opus-5-6", times: 2 })
    expect(twice).toMatchObject({ ran: `${HEPHAESTUS} on openai/gpt-6.3-sol#xhigh`, session: `${HEPHAESTUS} on openai/gpt-6.3-sol`, chosen: false })
    expect(twice.lines).toHaveLength(1)
  }), { git: true }, 30_000)

it.instance("Sisyphus on a GPT model the session was still set to goes to its own model", () =>
  Effect.gen(function* () {
    expect((yield* admit({ agent: SISYPHUS, model: "openai/gpt-6.2-sol" }, { agent: SISYPHUS, model: "openai/gpt-6.2-sol" })).ran)
      .toBe(`${SISYPHUS} on anthropic/claude-opus-5-6#high`)
  }), { git: true }, 30_000)

it.instance("a prompt that names only the agent gets that agent, not its counterpart", () =>
  Effect.gen(function* () {
    expect((yield* admit({ agent: SISYPHUS, model: "anthropic/claude-opus-5-5" }, { agent: HEPHAESTUS, model: "anthropic/claude-opus-5-5" })).ran)
      .toBe(`${HEPHAESTUS} on openai/gpt-6.3-sol#xhigh`)
  }), { git: true }, 30_000)

it.instance("a model named for the prompt stays, and the agent changes", () =>
  Effect.gen(function* () {
    const typed = yield* admit({ agent: HEPHAESTUS, model: "openai/gpt-6.3-sol" }, { agent: HEPHAESTUS, model: "anthropic/claude-opus-5-5" })
    expect(typed).toMatchObject({ ran: `${SISYPHUS} on anthropic/claude-opus-5-5#`, chosen: true, lines: [] })
    const once = yield* admit({ agent: SISYPHUS, model: "anthropic/claude-opus-5-6" },
      { agent: SISYPHUS, model: "anthropic/claude-opus-5-6", promptOptions: { model: route("openai/gpt-6.2-sol") } })
    expect(once).toMatchObject({ ran: `${HEPHAESTUS} on openai/gpt-6.2-sol#`, lines: [] })
  }), { git: true }, 30_000)

it.instance("security-verified work keeps its accounts, and a coordinator kept on its route keeps its model", () =>
  Effect.gen(function* () {
    expect((yield* admit({ agent: HEPHAESTUS, model: "anthropic-cybersec/claude-opus-5-5" }, { agent: HEPHAESTUS, model: "anthropic-cybersec/claude-opus-5-5" })).ran)
      .toBe(`${SISYPHUS} on anthropic-cybersec/claude-opus-5-5#`)
    const kept = yield* admit({ agent: SISYPHUS, model: "openai/gpt-6.2-sol",
      metadata: (sessionId) => ({ vibeterm: { coordinatorRoute: { sessionId, revision: 1, route: "keep", at: 1, by: "cli" } } }) },
    { agent: SISYPHUS, model: "openai/gpt-6.2-sol" })
    expect(kept).toMatchObject({ ran: `${HEPHAESTUS} on openai/gpt-6.2-sol#`, lines: [] })
  }), { git: true }, 30_000)

it.instance("a session on the right company, and a line only the person reads, change nothing", () =>
  Effect.gen(function* () {
    expect(yield* admit({ agent: HEPHAESTUS, model: "openai/gpt-6.2-sol" }, { agent: HEPHAESTUS, model: "openai/gpt-6.2-sol" }))
      .toMatchObject({ ran: `${HEPHAESTUS} on openai/gpt-6.2-sol#`, lines: [] })
    expect((yield* admit({ agent: HEPHAESTUS, model: "anthropic/claude-opus-5-6" }, { agent: HEPHAESTUS, model: "anthropic/claude-opus-5-6", ignored: true })).lines)
      .toEqual([])
  }), { git: true }, 30_000)
