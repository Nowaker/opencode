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
  readyModelDefaults,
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

  const stored = { agent: null, model: "openai/gpt-6.2-sol", variant: "low" }
  const withDefault = (key: string, saved: typeof stored | null, kind: string): TuiSessionOptions => {
    // An owner may list a default this TUI does not know, which the wire carries under its own key.
    const row = { key: key as "session.spawnModel", stored: saved, resolved: { profile: null, label: "shown", source: { kind, label: "why" } }, agents: [], models: [] }
    const spawn = { key: "session.spawnModel", scope: "session" as const, label: "Spawn model", value: null, resolved: "inherit", source: { kind: "caller", label: "" }, summary: "inherit", changed: false, editable: false }
    return { ...catalog, rows: [...catalog.rows, spawn], extensions: { modelDefaults: { version: 1, state: { kind: "ready", ownerEpoch: "a", revision: "1", rows: [row] } } } }
  }

  test("a saved spawn model the owner cannot run says so instead of what replaces it", () => {
    const footer = (kind: string) =>
      advancedRows({ options: {}, defaultPriority: "P1", session: true, catalog: withDefault("session.spawnModel", stored, kind) })
        .find((item) => item.title === "Spawn model")?.footer
    expect(footer("session")).toBe("shown · why")
    expect(footer("agent-pin")).toBe("saved: openai/gpt-6.2-sol low · not used on this machine")
  })

  test("the prompt line names a saved spawn model, and that it is not used here, after the session's other changes", () => {
    const changed = (key: string, saved: typeof stored | null, kind: string) => changedSessionOptions(withDefault(key, saved, kind))
    expect(changed("session.spawnModel", stored, "session")).toEqual(["session priority low", "session spawn model"])
    expect(changed("session.spawnModel", stored, "agent-pin")).toEqual(["session priority low", "session spawn model not used"])
    expect(changed("session.spawnModel", null, "caller")).toEqual(["session priority low"])
  })

  test("a subtask default an owner lists changes nothing: its row stays the host's", () => {
    const options = withDefault("session.subtaskModel", stored, "session")
    expect(readyModelDefaults(options)).toEqual([])
    expect(changedSessionOptions(options)).toEqual(["session priority low"])
    expect(advancedRows({ options: {}, defaultPriority: "P1", session: true, catalog: options }).find((item) => item.title === "Subtask model"))
      .toMatchObject({ footer: "openai/gpt-6.2-sol xhigh · Sisyphus-Junior pin", changed: false })
  })

  test("once the owner lists its subtask models, their row counts the picks, and the prompt line says how many count", () => {
    const pick = { model: "openai/gpt-6.2-sol", variant: "low" }
    const row = (name: string, picked: boolean, pickUsable = true) =>
      ({ kind: "category" as const, name, setting: { model: null, variant: null }, pick: picked ? pick : null, pickUsable })
    const shown = (rows: ReturnType<typeof row>[], notApplied?: string) => {
      const options: TuiSessionOptions = { ...catalog, extensions: { subtaskModels: { version: 1, state: {
        kind: "ready", ownerEpoch: "a", revision: "1", rows, models: [], otherPicks: 0, ...(notApplied ? { notApplied } : {}),
      } } } }
      const item = advancedRows({ options: {}, defaultPriority: "P1", session: true, catalog: options }).find((entry) => entry.title === "Subtask models")
      return [item?.footer, item?.changed, ...changedSessionOptions(options)]
    }
    expect(shown([row("quick", false), row("deep", false)])).toEqual(["OMO's settings", false, "session priority low"])
    expect(shown([row("quick", true), row("deep", true, false)])).toEqual(["2 of 2 picked", true, "session priority low", "session subtask models 2"])
    expect(shown([row("quick", true, false), row("deep", false)]))
      .toEqual(["1 of 2 picked", true, "session priority low", "session subtask models 1 not used"])
    expect(shown([row("quick", true)], "a reason")).toEqual(["1 of 1 picked", true, "session priority low", "session subtask models 1 not used"])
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
