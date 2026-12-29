import { expect, test } from "bun:test"
import { Effect } from "effect"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import type { Agent } from "@/agent/agent"
import { Plugin } from "@/plugin"
import { AutoSwitch } from "@/session/auto-switch"
import type { AutoSwitchSchema } from "@/session/auto-switch-schema"
import { SessionID } from "@/session/schema"

const plugin = Plugin.Service.of({
  init: () => Effect.void,
  list: () =>
    Effect.succeed([{ "experimental.chat.autoSwitch.prepare": async (_input, output) => void (output.decision = "allow") }]),
  trigger: (_name, _input, output) => Effect.succeed(output),
} satisfies Plugin.Interface)

const registered = (name: string, providerID: string, modelID: string, variant: string): Agent.Info => ({
  name,
  mode: "primary",
  prompt: `<${name}>`,
  permission: [],
  options: {},
  model: { providerID: ProviderV2.ID.make(providerID), modelID: ModelV2.ID.make(modelID) },
  variant,
})
const hephaestus = registered("Hephaestus - Deep Agent", "openai", "gpt-6.2-sol", "xhigh")
const sisyphus = registered("Sisyphus - ultraworker", "anthropic", "claude-opus-5-5", "high")
const sol = (variant: string): AutoSwitchSchema.Route => ({ agent: hephaestus.name, providerID: "openai", modelID: "gpt-6.2-sol", variant })
const opus = (variant: string): AutoSwitchSchema.Route => ({ agent: sisyphus.name, providerID: "anthropic", modelID: "claude-opus-5-5", variant })

const authorize = (source: AutoSwitchSchema.Route, target: AutoSwitchSchema.Route, sourceModel = source.modelID) =>
  Effect.runPromise(
    AutoSwitch.authorizeAgent({
      sessionID: SessionID.make("ses_authorize"),
      source: { ...source, modelID: sourceModel },
      target,
      sourceAgent: source.agent === hephaestus.name ? hephaestus : sisyphus,
      targetAgent: target.agent === hephaestus.name ? hephaestus : sisyphus,
      plugin,
    }),
  )

test.each(["medium", "high", "xhigh"])("Sol at %s may swap to Sisyphus on its registered Opus high", async (variant) => {
  expect(await authorize(sol(variant), opus("high"))).toBe(true)
})

test("a reverse swap to Opus at another variant than Sisyphus registers is refused", async () => {
  expect(await authorize(sol("medium"), opus("max"))).toBe(false)
})

test("a reverse swap from another model than Hephaestus registers is refused", async () => {
  expect(await authorize(sol("high"), opus("high"), "gpt-6.2-other")).toBe(false)
})

test.each([null, "low", "medium", "high", "max"])("a forward swap may start from Sisyphus's registered model at effort %s", async (variant) => {
  expect(await authorize({ ...opus("high"), variant }, sol("xhigh"))).toBe(true)
  expect(await authorize({ ...opus("high"), variant }, sol("medium"))).toBe(false)
  expect(await authorize({ ...opus("high"), variant }, sol("xhigh"), "claude-opus-5-6")).toBe(false)
})

// Whoever starts a subtask picks its model, so it often is another one than its agent registers.
test.each([
  ["a subtask", "subagent", "claude-opus-5-5", true],
  ["a subtask on its agent's own model", "subagent", "claude-sonnet-5-5", true],
  ["a main agent", "primary", "claude-opus-5-5", false],
  ["a main agent on its own model", "primary", "claude-sonnet-5-5", true],
] as const)("%s keeps its agent on the other side: %s on %s, %s", async (_, mode, modelID, allowed) => {
  const junior = { ...registered("Sisyphus-Junior", "anthropic", "claude-sonnet-5-5", "high"), mode }
  expect(await Effect.runPromise(AutoSwitch.authorizeAgent({
    sessionID: SessionID.make("ses_authorize"),
    source: { ...opus("high"), agent: junior.name, modelID },
    target: { ...sol("high"), agent: junior.name },
    sourceAgent: junior,
    targetAgent: junior,
    plugin,
  }))).toBe(allowed)
})
