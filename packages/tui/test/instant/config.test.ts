import { expect, test } from "bun:test"
import path from "path"
import { InstantConfig } from "../../src/instant/config"
import { tmpdir } from "../fixture/fixture"

const read = async (config: unknown, progress?: string) => {
  await using tmp = await tmpdir()
  await Bun.write(path.join(tmp.path, "tui.json"), JSON.stringify(config))
  return InstantConfig.read({ OPENCODE_CONFIG_DIR: tmp.path, OPENCODE_STARTUP_PROGRESS: progress })
}

test("the instant screen reads prompt sizes, percentages and the home screen layout", async () => {
  const settings = await read({
    prompt: { min_height: "25%", max_height: "100%", max_width: "80%" },
    home: { logo: false, tips: false, prompt_position: "top", prompt_min_height: "35%", prompt_max_height: 12, session_title: true },
  })
  expect(settings).toMatchObject({
    promptMinHeight: "25%",
    promptMaxHeight: "100%",
    promptMaxWidth: "80%",
    homeLogo: false,
    homeTips: false,
    homeSessionTitle: true,
    homePromptPosition: "top",
    homePromptMinHeight: "35%",
    homePromptMaxHeight: 12,
  })
})

test("the instant screen ignores sizes and positions tui.json would reject", async () => {
  const settings = await read({
    prompt: { min_height: "0%", max_height: "150%", max_width: 0 },
    home: { logo: "no", tips: "no", prompt_position: "left", session_title: "yes" },
  })
  expect(settings).toMatchObject({
    promptMinHeight: undefined,
    promptMaxHeight: undefined,
    promptMaxWidth: undefined,
    homeLogo: true,
    homeTips: undefined,
    homeSessionTitle: false,
    homePromptPosition: "middle",
  })
})

test.each([
  [undefined, undefined, false],
  [true, undefined, true],
  [true, "0", false],
  [false, "1", true],
] as const)("startup progress resolves config %s and environment %s to %s", async (progress, env, enabled) => {
  const settings = await read({ startup: { progress, instant_prompt: false, early_input: false } }, env)
  expect(settings.startupProgress).toBe(enabled)
})

test("the instant screen reads agent_display.prompt and keeps the default look for anything else", async () => {
  expect((await read({ agent_display: { prompt: { name: "shortened", square: true } } })).agentPrompt).toEqual({
    name: "shortened",
    square: true,
  })
  expect((await read({ agent_display: { prompt: { name: "short", square: "yes" } } })).agentPrompt).toEqual({
    name: "full",
    square: false,
  })
  // An explicit empty value, because `read` also merges the global tui.json of whoever runs the test.
  expect((await read({ agent_display: { prompt: {} } })).agentPrompt).toEqual({ name: "full", square: false })
})
