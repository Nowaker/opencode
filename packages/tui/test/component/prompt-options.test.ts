import { describe, expect, test } from "bun:test"
import type { TuiSessionOptions } from "@opencode-ai/plugin/tui"
import {
  advancedLine,
  advancedRows,
  changedPromptOptions,
  changedSessionOptions,
  showsOptionsSummary,
  promptOptionsRequest,
  readPromptOptions,
  turnChoices,
  withEngineSessionRows,
} from "../../src/component/prompt/prompt-options"

describe("prompt options", () => {
  test("the summary names only what differs from the defaults", () => {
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

  const shown = (changed: string[], key: string | undefined, room: number) =>
    advancedLine(changed, key, room, Bun.stringWidth)
  const text = (changed: string[], key: string | undefined, room: number) =>
    shown(changed, key, room).map((part) => part.text).join(" ")

  test("the prompt line dims the name like a footer hint, shows its key, and highlights what changed", () => {
    expect(shown([], "ctrl+o", 40)).toEqual([
      { text: "≡ Advanced", tone: "name" },
      { text: "ctrl+o", tone: "key" },
    ])
    expect(shown(["P0", "auto-switch off"], "ctrl+o", 40)).toEqual([
      { text: "≡ Advanced", tone: "name" },
      { text: "P0 · auto-switch off", tone: "changed" },
      { text: "ctrl+o", tone: "key" },
    ])
    expect(text(["P0"], undefined, 40)).toBe("≡ Advanced P0")
  })

  test("a tight prompt line shortens the changes first, then drops the word, then the key", () => {
    const changed = ["P0", "auto-switch off", "auto-return on"]
    const steps = Array.from({ length: 60 }, (_, room) => text(changed, "ctrl+o", 59 - room))
    expect(steps.filter((step, index) => step !== steps[index - 1])).toEqual([
      "≡ Advanced P0 · auto-switch off · auto-return on ctrl+o",
      "≡ Advanced P0 · auto-switch off · … ctrl+o",
      "≡ Advanced P0 · … ctrl+o",
      "≡ Advanced … ctrl+o",
      "≡ … ctrl+o",
      "≡ …",
      "",
    ])
    steps.forEach((step, index) => expect(Bun.stringWidth(step)).toBeLessThanOrEqual(59 - index))
    expect([17, 16, 7].map((room) => text([], "ctrl+o", room))).toEqual(["≡ Advanced ctrl+o", "≡ ctrl+o", "≡"])
  })

  test("prompt.options_summary decides whether the prompt line shows it", () => {
    expect(showsOptionsSummary(undefined, [])).toBe(false)
    expect(showsOptionsSummary("changed", ["P0"])).toBe(true)
    expect(showsOptionsSummary("always", [])).toBe(true)
    expect(showsOptionsSummary("never", ["P0"])).toBe(false)
  })

  const catalog: TuiSessionOptions = {
    sessionID: "ses_a",
    rows: [
      { key: "prompt.autoSwitch", scope: "prompt", label: "Auto-switch", value: null, resolved: "Off", source: { kind: "session", label: "as the session" }, summary: "Off · as the session", changed: false, editable: true },
      { key: "session.autoSwitch", scope: "session", label: "Auto-switch", value: "inherit", resolved: "Off", source: { kind: "rule", label: "rule: [coordinator] title" }, summary: "Off · rule: [coordinator] title", changed: false, editable: true },
      { key: "session.priority", scope: "session", label: "Session priority", value: "low", resolved: "Low", source: { kind: "session", label: "this session" }, summary: "Low · this session", changed: true, editable: true },
      { key: "session.subtaskModel", scope: "session", label: "Subtask model", value: "openai/gpt-6.2-sol xhigh", resolved: "openai/gpt-6.2-sol xhigh", source: { kind: "agent-pin", label: "Sisyphus-Junior pin" }, summary: "openai/gpt-6.2-sol xhigh · Sisyphus-Junior pin", changed: false, editable: false },
    ],
  }

  test("the session's own changes follow the prompt's in the summary", () => {
    expect(changedSessionOptions(undefined)).toEqual([])
    expect(changedSessionOptions(catalog)).toEqual(["session priority low"])
  })

  test("the modal lists this prompt's rows, then the session's from the host, and only the prompt's without one", () => {
    const rows = advancedRows({ options: { priority: "P0" }, defaultPriority: "P1", session: true, catalog })
    expect(rows.map((row) => [row.kind, row.title, row.footer, row.changed])).toEqual([
      ["prompt", "Priority", "P0 urgent", true],
      ["prompt", "Auto-switch", "Session · Off", false],
      ["prompt", "Auto-return", "Session", false],
      ["session", "Auto-switch", "Off · rule: [coordinator] title", false],
      ["session", "Session priority", "Low · this session", true],
      ["session", "Subtask model", "openai/gpt-6.2-sol xhigh · Sisyphus-Junior pin", false],
    ])
    const stock = advancedRows({ options: { autoSwitch: "off" }, defaultPriority: "P1", session: true })
    expect(stock.map((row) => [row.title, row.footer])).toEqual([
      ["Priority", "P1 high · default"],
      ["Auto-switch", "Off"],
      ["Auto-return", "Session"],
    ])
    const home = { sessionID: null, rows: catalog.rows.filter((row) => row.key === "session.subtaskModel") }
    expect(advancedRows({ options: {}, defaultPriority: "P2", session: false, catalog: home }).map((row) => row.title))
      .toEqual(["Priority", "Auto-switch", "Auto-return", "Subtask model"])
  })

  test("the engine's own auto-switch fills the session rows a host leaves out, and never replaces one it has", () => {
    const engine = { sessionID: "ses_a", autoSwitch: { text: "Auto-switch: On", detail: "default" }, autoReturn: { text: "Auto-return: Off" }, returnPreference: "off" as const }
    const stock = withEngineSessionRows(undefined, engine)
    expect(stock.rows.map((row) => [row.key, row.summary, row.changed])).toEqual([
      ["session.autoSwitch", "On · default", false],
      ["session.autoReturn", "Off", true],
    ])
    expect(changedSessionOptions(stock)).toEqual(["session auto-return off"])
    const hosted = withEngineSessionRows(catalog, engine)
    expect(hosted.rows.map((row) => [row.key, row.summary])).toEqual([
      ["prompt.autoSwitch", "Off · as the session"],
      ["session.autoReturn", "Off"],
      ["session.autoSwitch", "Off · rule: [coordinator] title"],
      ["session.priority", "Low · this session"],
      ["session.subtaskModel", "openai/gpt-6.2-sol xhigh · Sisyphus-Junior pin"],
    ])
  })
})
