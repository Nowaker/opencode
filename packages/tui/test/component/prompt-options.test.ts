import { describe, expect, test } from "bun:test"
import {
  changedPromptOptions,
  promptOptionsRequest,
  readPromptOptions,
  turnChoices,
} from "../../src/component/prompt/prompt-options"

describe("prompt options", () => {
  test("the collapsed row names only what differs from the defaults", () => {
    expect(changedPromptOptions({}, "P1")).toEqual([])
    expect(changedPromptOptions({ priority: "P1" }, "P1")).toEqual([])
    expect(changedPromptOptions({ priority: "P0", autoSwitch: "off" }, "P1")).toEqual(["P0", "auto-switch off"])
    expect(changedPromptOptions({ priority: "now", autoReturn: "inherit" }, "P2")).toEqual(["now", "auto-return inherit"])
  })

  test("a request carries the choices made and always names the priority", () => {
    expect(promptOptionsRequest({}, "P2")).toEqual({ promptOptions: { priority: "P2" } })
    expect(promptOptionsRequest({ priority: "P0", autoSwitch: "off", autoReturn: "inherit" }, "P1")).toEqual({
      promptOptions: { priority: "P0", autoSwitch: "off", autoReturn: "inherit" },
    })
  })

  test("a session offers its saved choice apart from inherit; a new session offers inherit as the default", () => {
    expect(turnChoices(true).map((choice) => [choice.label, choice.value])).toEqual([
      ["Session", undefined],
      ["Inherit", "inherit"],
      ["On", "on"],
      ["Off", "off"],
    ])
    expect(turnChoices(false).map((choice) => [choice.label, choice.value])).toEqual([
      ["Inherit", undefined],
      ["On", "on"],
      ["Off", "off"],
    ])
  })

  test("options handed over by a composer keep only the known vocabulary", () => {
    expect(readPromptOptions(undefined)).toEqual({})
    expect(readPromptOptions({ priority: "P3", autoSwitch: "on", autoReturn: "off" })).toEqual({
      priority: "P3",
      autoSwitch: "on",
      autoReturn: "off",
    })
    expect(readPromptOptions(JSON.parse('{"priority":"P9","autoSwitch":"maybe","autoReturn":"inherit"}'))).toEqual({
      autoReturn: "inherit",
    })
  })
})
