import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiSessionOptionRow } from "@opencode-ai/plugin/tui"
import { ENTER, rgb, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import type { NextTurnSource } from "../../../src/component/prompt/next-turn"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const CTRL_O = "\x0f"
const CTRL_C = "\x03"
const ESC = "\x1b"
// The rig counts one keypress per byte, so not the arrow key.
const DOWN = "\x0e"

const row = (key: string, label: string, more: Partial<TuiSessionOptionRow>): TuiSessionOptionRow => ({
  key, scope: "session", label, value: null, resolved: "On", source: { kind: "default", label: "default" },
  summary: "On · default", changed: false, editable: true, ...more,
})
const switches = [{ value: "inherit", label: "Inherit", detail: "Off · rule: agent plan" }, { value: "on", label: "On" }, { value: "off", label: "Off" }]
const rows = [
  row("prompt.autoSwitch", "Auto-switch", { scope: "prompt", choices: [{ value: "session", label: "Session", detail: "On · this session" }, ...switches] }),
  row("session.autoSwitch", "Auto-switch", { choices: switches }),
  row("session.autoSwitchWhen", "Auto-switch when", {
    value: "out", summary: "When out · this session",
    choices: [{ value: "settings", label: "As the settings say", detail: "When low · rule: project demos" }, { value: "out", label: "When out" }],
  }),
  row("session.subtaskModel", "Subtask model", { editable: false, summary: "test/model · pin", resolved: "test/model", details: [{ label: "category quick", value: "test/other" }] }),
]
// The override's model has variants, so all three of its pickers are there.
const nextTurn: NextTurnSource = {
  read: async () => ({ sessionID, ownerEpoch: "epoch-1", revision: "1", pending: { model: { providerID: "test", modelID: "other" } } }),
  write: async () => { throw new Error("nothing is written here") },
  subscribe: () => () => {},
  applied: () => undefined,
}

const inOptions = (body: (rig: Rig) => Promise<void>) =>
  withApp({ width: 120, height: 60, choices: true, nextTurn }, async (rig) => {
    rig.api.sessionOptions.register({ read: async () => ({ sessionID, rows }) })
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("the advanced options", () => rig.frame().includes("Advanced options") && rig.frame().includes("Subtask model") && rig.filterFocused())
    await body(rig)
  })

/** The dialog titled `title` with an empty search and its cursor on the row that holds `text` and `value`. */
const at = async (rig: Rig, title: string, text: string, value: string) => {
  await rig.until(`${title}, on ${text}`, () => {
    const lines = rig.frame().split("\n")
    return lines.some((line) => new RegExp(`${title}\\s+esc`).test(line)) && lines.some((line) => /^\W*Search\W*$/.test(line)) &&
      rig.filterFocused() && lines.some((line) => line.includes(text) && line.includes(value) && rig.hasBackground(text, line, rig.theme().primary))
  })
  // The dialog puts its cursor on that row once more in a timer it set when it opened. One set now runs after it.
  await new Promise((resolve) => setTimeout(resolve, 1))
}
const opened = (rig: Rig, title: string) =>
  rig.until(title, () => new RegExp(`${title.replace(/[()]/g, "\\$&")}\\s+esc`).test(rig.frame()) && rig.filterFocused())

test("Escape goes one step back from every submenu, to the row it was opened from", async () => {
  await inOptions(async (rig) => {
    for (const [index, [title, value, screen]] of [
      ["Priority", "P1 high", "Priority"], ["Auto-switch", "Session", "Auto-switch"], ["Auto-return", "Session", "Auto-return"],
      ["Next turn", "test/other", "Next turn"], ["Auto-switch", "On · default", "Auto-switch"],
      ["Auto-switch when", "When out", "Auto-switch when"], ["Subtask model", "test/model", "Subtask model (read-only)"],
    ].entries()) {
      if (index > 0) await rig.press(DOWN)
      await at(rig, "Advanced options", title, value)
      await rig.press(ENTER)
      await opened(rig, screen)
      await rig.press("t")
      await rig.press(ESC)
      await at(rig, "Advanced options", title, value)
    }
    await rig.press(ESC)
    await rig.until("the dialog to close", () => !rig.api.ui.dialog.open)
  })
})

test("Escape goes back through the next turn's own menu, and ctrl+c closes everything from its deepest one", async () => {
  await inOptions(async (rig) => {
    await rig.click("Next turn", "until used")
    await opened(rig, "Next turn")
    for (const [index, [title, value]] of [["Agent", "Session's agent"], ["Model", "test/other"], ["Variant", "Model's default"]].entries()) {
      if (index > 0) await rig.press(DOWN)
      await at(rig, "Next turn", title, value)
      await rig.press(ENTER)
      await opened(rig, `Next turn: ${title.toLowerCase()}`)
      await rig.press("t")
      await rig.press(ESC)
      await at(rig, "Next turn", title, value)
    }
    await rig.press(ESC)
    await at(rig, "Advanced options", "Next turn", "test/other")
    await rig.press(ENTER)
    await opened(rig, "Next turn")
    await rig.press(ENTER)
    await opened(rig, "Next turn: agent")
    await rig.press(CTRL_C)
    await rig.until("everything to close", () => !rig.api.ui.dialog.open)
  })
})

test("a click on a submenu's esc goes back too, and a dialog that names no step back closes as before", async () => {
  await inOptions(async (rig) => {
    await rig.click("Priority")
    await opened(rig, "Priority")
    await rig.click("esc", "Priority")
    await at(rig, "Advanced options", "Priority", "P1 high")

    const { DialogSelect } = rig.api.ui
    let closed = 0
    for (const title of ["Plugin menu", "Plugin submenu"])
      rig.api.ui.dialog.replace(() => <DialogSelect title={title} options={[{ title: "Row", value: "row" }]} />, () => closed++)
    await opened(rig, "Plugin submenu")
    await rig.press(ESC)
    await rig.until("the dialog to close", () => !rig.api.ui.dialog.open)
    expect(closed).toBe(2)
  })
})

test("a choice that follows something says, dimmed, what that comes to now", async () => {
  await inOptions(async (rig) => {
    const says = async (screen: string, label: string, detail: string) => {
      await opened(rig, screen)
      await rig.until(`${label}: ${detail}`, () => rig.frame().includes(`${label}   ${detail}`))
      return rig.fg(detail)
    }
    await rig.click("Auto-switch when")
    // The session has a choice of its own, so the cursor is elsewhere and this row is drawn as it is.
    expect(await says("Auto-switch when", "As the settings say", "When low · rule: project demos")).toEqual(rgb(rig.theme().textMuted))
    await rig.evidence("advanced-options-settings-choice")
    await rig.press(ESC)
    await at(rig, "Advanced options", "Auto-switch when", "When out")
    await rig.click("Auto-switch", "On · default")
    await says("Auto-switch", "Inherit", "Off · rule: agent plan")
    await rig.press(ESC)
    await at(rig, "Advanced options", "Auto-switch", "On · default")
    await rig.click("Auto-switch", "Session")
    await says("Auto-switch", "Session", "On · this session")
    expect(rig.frame()).toContain("Inherit   Off · rule: agent plan")
  })
})
