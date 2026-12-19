import { expect, test } from "bun:test"
import { AutoSwitch } from "@/session/auto-switch"

const sol = { providerID: "openai", modelID: "gpt-6.2-sol" }
const opus = { providerID: "anthropic", modelID: "claude-opus-5-5" }

test.each(["sisyphus", "Sisyphus", "Sisyphus - ultraworker"])("%s has a Hephaestus counterpart on GPT", (agent) => {
  expect(AutoSwitch.gptCounterpart(agent, sol)).toBe("Hephaestus - Deep Agent")
})

test("a GPT account pin uses the same primary agent as the ordinary route", () => {
  expect(AutoSwitch.gptCounterpart("Sisyphus - ultraworker", {
    providerID: "openai-meridian",
    modelID: "fixture/gpt-6.2-sol",
  })).toBe("Hephaestus - Deep Agent")
})

test("Claude does not change the requested primary agent", () => {
  expect(AutoSwitch.gptCounterpart("Sisyphus - ultraworker", opus)).toBeUndefined()
})

test("a Claude model ID under the legacy OpenAI Meridian alias is not a GPT route", () => {
  expect(AutoSwitch.gptCounterpart("Sisyphus - ultraworker", { ...opus, providerID: "openai-meridian" })).toBeUndefined()
})

test.each(["Oracle", "Explore", "Librarian", "Momus", "Metis", "Sisyphus-Junior", "Hephaestus - Deep Agent"])(
  "%s is not remapped on GPT",
  (agent) => expect(AutoSwitch.gptCounterpart(agent, sol)).toBeUndefined(),
)

test.each(["hephaestus", "Hephaestus", "Hephaestus - Deep Agent"])("%s has a Sisyphus counterpart off GPT", (agent) => {
  expect(AutoSwitch.claudeCounterpart(agent, opus)).toBe("Sisyphus - ultraworker")
})

test.each([sol, { providerID: "openai-meridian", modelID: "fixture/gpt-6.2-sol" }])("Hephaestus keeps GPT routes", (route) => {
  expect(AutoSwitch.claudeCounterpart("Hephaestus - Deep Agent", route)).toBeUndefined()
})

test.each(["Sisyphus - ultraworker", "Oracle"])("%s is not remapped off GPT", (agent) => {
  expect(AutoSwitch.claudeCounterpart(agent, opus)).toBeUndefined()
})
