import { describe, expect, test } from "bun:test"
import type { TuiSessionOptions } from "@opencode-ai/plugin/tui"
import {
  advancedRows,
  promptOptionsRequest,
  readPromptOptions,
  turnChoices,
  withEngineSessionRows,
} from "../../src/component/prompt/prompt-options"

describe("prompt options", () => {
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

  const catalog: TuiSessionOptions = {
    sessionID: "ses_a",
    rows: [
      { key: "prompt.autoSwitch", scope: "prompt", label: "Auto-switch", value: null, resolved: "Off", source: { kind: "session", label: "as the session" }, summary: "Off · as the session", changed: false, editable: true },
      { key: "session.autoSwitch", scope: "session", label: "Auto-switch", value: "inherit", resolved: "Off", source: { kind: "rule", label: "rule: [coordinator] title" }, summary: "Off · rule: [coordinator] title", changed: false, editable: true },
      { key: "session.priority", scope: "session", label: "Session priority", value: "low", resolved: "Low", source: { kind: "session", label: "this session" }, summary: "Low · this session", changed: true, editable: true },
      { key: "session.subtaskModel", scope: "session", label: "Subtask model", value: "openai/gpt-6.2-sol xhigh", resolved: "openai/gpt-6.2-sol xhigh", source: { kind: "agent-pin", label: "Sisyphus-Junior pin" }, summary: "openai/gpt-6.2-sol xhigh · Sisyphus-Junior pin", changed: false, editable: false },
    ],
  }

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

  test("a saved model default the owner cannot run says so instead of what replaces it", () => {
    const footer = (kind: string) => {
      const stored = { agent: null, model: "openai/gpt-6.2-sol", variant: "low" }
      const row = { key: "session.subtaskModel" as const, stored, resolved: { profile: null, label: "shown", source: { kind, label: "why" } }, agents: [], models: [] }
      const state = { kind: "ready" as const, ownerEpoch: "a", revision: "1", rows: [row] }
      return advancedRows({ options: {}, defaultPriority: "P1", session: true, catalog: { ...catalog, extensions: { modelDefaults: { version: 1, state } } } })
        .find((item) => item.title === "Subtask model")?.footer
    }
    expect(footer("session")).toBe("shown · why")
    expect(footer("agent-pin")).toBe("saved: openai/gpt-6.2-sol low · not used on this machine")
  })

  test("the engine's own auto-switch fills the session rows a host leaves out, and never replaces one it has", () => {
    const engine = { sessionID: "ses_a", autoSwitch: { text: "Auto-switch: On", detail: "default" }, autoReturn: { text: "Auto-return: Off" }, returnPreference: "off" as const }
    const stock = withEngineSessionRows(undefined, engine)
    expect(stock.rows.map((row) => [row.key, row.summary, row.changed])).toEqual([
      ["session.autoSwitch", "On · default", false],
      ["session.autoReturn", "Off", true],
    ])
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
