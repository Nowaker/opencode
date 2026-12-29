import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiSessionOptionRow, TuiSessionOptionsSource } from "@opencode-ai/plugin/tui"
import { TextAttributes } from "@opentui/core"
import { withPrompt, wait } from "../../fixture/prompt-app"
import { directory, json } from "../../fixture/tui-sdk"
import { ENTER, forkID, rgb, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import type { NextTurnSource, NextTurnState } from "../../../src/component/prompt/next-turn"
import { contrast } from "../../../src/util/contrast"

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

/** The same owner, whose writes wait for the scenario to answer them. */
function slowOwner() {
  let state: NextTurnState = { sessionID, ownerEpoch: "epoch-1", revision: "1", pending: { model: { providerID: "test", modelID: "other" } } }
  const held: Record<"saves" | "refuses", () => Promise<void>>[] = []
  const source: NextTurnSource = {
    ...nextTurn,
    read: async () => state,
    write: (input) => new Promise((resolve, reject) => {
      // The TUI acts on the answer within the promise's own callbacks, which all run before the next timer.
      const answer = (give: () => void) => async () => {
        give()
        await new Promise((done) => setTimeout(done, 1))
      }
      held.push({
        saves: answer(() => resolve((state = { sessionID, ownerEpoch: "epoch-1", revision: "2", ...(input.profile ? { pending: input.profile } : {}) }))),
        refuses: answer(() => reject(new Error("The owner refused it."))),
      })
    }),
  }
  return { source, held }
}

const inOptions = (body: (rig: Rig) => Promise<void>, options?: { nextTurn?: NextTurnSource; mode?: "dark" | "light" }) =>
  withApp({ width: 120, height: 60, choices: true, nextTurn, ...options }, async (rig) => {
    rig.api.sessionOptions.register({ read: async () => ({ sessionID, rows }) })
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("the advanced options", () => rig.frame().includes("Advanced options") && rig.frame().includes("Subtask model") && rig.filterFocused())
    await body(rig)
  })

/** The dialog titled `title` with nothing but `search` typed and its cursor on the row that holds `text` and `value`. */
const at = async (rig: Rig, title: string, text: string, value: string, search = "Search") => {
  await rig.until(`${title}, on ${text}`, () => {
    const lines = rig.frame().split("\n")
    return lines.some((line) => new RegExp(`${title}\\s+esc`).test(line)) && lines.some((line) => new RegExp(`^\\W*${search}\\W*$`).test(line)) &&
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

test("a step back finds the list as it was left, typed search and row; a choice starts it over", async () => {
  await inOptions(async (rig) => {
    await rig.press("auto")
    await at(rig, "Advanced options", "Auto-switch", "On · default", "auto")
    await rig.press(`${DOWN}${DOWN}`)
    await at(rig, "Advanced options", "Auto-return", "Session", "auto")
    await rig.press(ENTER)
    await opened(rig, "Auto-return")
    await rig.press(ESC)
    await at(rig, "Advanced options", "Auto-return", "Session", "auto")
    await rig.press(ENTER)
    await opened(rig, "Auto-return")
    await rig.click("Off")
    await at(rig, "Advanced options", "Auto-return", "Off")

    await rig.press("next")
    await at(rig, "Advanced options", "Next turn", "test/other", "next")
    await rig.press(ENTER)
    await opened(rig, "Next turn")
    await rig.press("model")
    await at(rig, "Next turn", "Model", "test/other", "model")
    await rig.press(ENTER)
    await opened(rig, "Next turn: model")
    await rig.press(ESC)
    await at(rig, "Next turn", "Model", "test/other", "model")
    await rig.press(ESC)
    await at(rig, "Advanced options", "Next turn", "test/other", "next")
  })
})

test.each([
  ["saves", ESC], ["refuses", ESC], ["saves", CTRL_C], ["refuses", CTRL_C],
] as const)("a choice the owner %s only after someone left it (%j) moves nothing on their screen", async (answer, key) => {
  const owner = slowOwner()
  await inOptions(async (rig) => {
    await rig.click("Next turn", "test/other")
    await opened(rig, "Next turn")
    await rig.click("Agent", "Session's agent")
    await opened(rig, "Next turn: agent")
    await rig.press("plan")
    await rig.until("only Plan", () => rig.frame().split("\n").some((line) => /^\s+Plan\s*$/.test(line)) && !/^\W+Build\s*$/m.test(rig.frame()))
    await rig.press(ENTER)
    await rig.until("the write", () => owner.held.length === 1)
    await rig.press(key)
    if (key === ESC) {
      await opened(rig, "Next turn")
      await rig.press(ESC)
      await at(rig, "Advanced options", "Next turn", "test/other")
    }
    await rig.until("the way out", () => rig.api.ui.dialog.open === (key === ESC))
    await owner.held[0][answer]()
    expect(rig.api.ui.dialog.open).toBe(key === ESC)
    if (answer === "refuses") await rig.until("the refusal", () => rig.frame().includes("The owner refused it."))
    // What is typed now goes to the list they went back to, and the choice is saved or not as the owner said.
    if (key === ESC) await rig.press("next")
    if (key === ESC) await at(rig, "Advanced options", "Next turn", answer === "saves" ? "Plan" : "test/other", "next")
  }, { nextTurn: owner.source })
})

test.each(["saves", "refuses"] as const)("another session closes the menu, and what the first one's owner %s then opens nothing there", async (answer) => {
  const owner = slowOwner()
  await inOptions(async (rig) => {
    await rig.click("Next turn", "test/other")
    await opened(rig, "Next turn")
    await rig.click("Agent", "Session's agent")
    await opened(rig, "Next turn: agent")
    await rig.click("Plan")
    await rig.until("the write", () => owner.held.length === 1)
    rig.api.route.navigate("session", { sessionID: forkID })
    await rig.until("the other session's prompt", () => rig.api.prompt.snapshot().sessionID === forkID && rig.api.prompt.snapshot().ready)
    expect(rig.api.ui.dialog.open).toBe(false)
    await owner.held[0][answer]()
    expect(rig.api.ui.dialog.open).toBe(false)
    if (answer === "refuses") await rig.until("the refusal, with the session it is about", () => rig.frame().includes("Apply revert: The owner refused it."))
    // The other session's prompt has the keyboard.
    await rig.press("x")
    await rig.until("the typed text", () => rig.draft().input === "x")
  }, { nextTurn: owner.source })
})

test("Clear, answered after everything was closed, opens nothing", async () => {
  const owner = slowOwner()
  await inOptions(async (rig) => {
    await rig.click("Next turn", "test/other")
    await opened(rig, "Next turn")
    await rig.click("Clear")
    await rig.until("the write", () => owner.held.length === 1)
    await rig.press(CTRL_C)
    await rig.until("everything to close", () => !rig.api.ui.dialog.open)
    await owner.held[0].saves()
    expect(rig.api.ui.dialog.open).toBe(false)
  }, { nextTurn: owner.source })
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

test.each(["dark", "light"] as const)("on the highlighted row the detail stays weaker than the choice, and readable (%s)", async (mode) => {
  await inOptions(async (rig) => {
    await rig.press(DOWN)
    await rig.click("Auto-switch", "Session")
    const line = "Session   On · this session"
    await at(rig, "Auto-switch", "Session", "On · this session")
    const [choice, detail] = [rig.span("Session", line), rig.span("On · this session", line)]
    if (!choice || !detail) throw new Error(rig.frame())
    expect(rgb(detail.bg)).toEqual(rgb(rig.theme().primary))
    expect(contrast(detail.fg, detail.bg)).toBeLessThan(contrast(choice.fg, choice.bg))
    expect(contrast(detail.fg, detail.bg)).toBeGreaterThanOrEqual(3)
    expect([choice, detail].map((span) => (span.attributes & TextAttributes.BOLD) !== 0)).toEqual([true, false])
    await rig.evidence(`advanced-options-highlighted-${mode}`)
  }, { mode })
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

test.each([[true, directory], [undefined, undefined]] as const)("the home prompt names its folder to a source that takes one (%p)", async (supportsHomeDirectory, expected) => {
  await withPrompt(async (rig) => {
    const targets: Parameters<TuiSessionOptionsSource["read"]>[0][] = []
    rig.api.sessionOptions.register({
      supportsHomeDirectory,
      read: async (target) => {
        targets.push(target)
        return { sessionID: null, rows }
      },
    })
    await wait(() => targets.length > 0)
    expect(targets[0]).toMatchObject({ agent: "build", model: "test/model" })
    expect(targets[0].directory).toBe(expected)
  }, { home: true })
})

test("the home prompt goes by the folder the session will start in, and says nothing for a worktree still to be made", async () => {
  await withPrompt(async (rig) => {
    const targets: Parameters<TuiSessionOptionsSource["read"]>[0][] = []
    rig.api.sessionOptions.register({
      supportsHomeDirectory: true,
      read: async (target) => {
        targets.push(target)
        return { sessionID: null, rows: [row("prompt.autoSwitch", "Auto-switch", { scope: "prompt", choices: [{ value: "inherit", label: "Inherit", detail: `On · in ${target.directory}` }] })] }
      },
    })
    const shows = async (text: string) => {
      for (let attempt = 0; attempt < 200 && !(await rig.settle()).includes(text); attempt++) await Bun.sleep(10)
      expect(rig.frame()).toContain(text)
    }
    const autoSwitch = async () => {
      await rig.press(CTRL_O)
      await shows("Advanced options")
      await rig.press("auto-switch")
      await rig.press(ENTER)
      await shows("Inherit")
      const frame = await rig.settle()
      await rig.press(CTRL_C)
      return frame.split("\n").find((line) => line.includes("Inherit"))?.trim()
    }
    const move = async () => {
      rig.api.keymap.dispatchCommand("session.move")
      await shows("/elsewhere")
    }
    await wait(() => targets.length > 0)

    await move()
    await rig.press("elsewhere")
    await rig.press(ENTER)
    await wait(() => targets.at(-1)?.directory === "/elsewhere")
    expect(await autoSwitch()).toContain("Inherit   On · in /elsewhere")

    await move()
    rig.api.keymap.dispatchCommand("dialog.move_session.new")
    await wait(() => targets.at(-1)?.directory === undefined)
    expect(await autoSwitch()).toMatch(/Inherit$/)
  }, {
    home: true,
    fetch: (url) => {
      if (url.pathname.endsWith("/directories")) return json([{ directory }, { directory: "/elsewhere" }])
      if (url.pathname.endsWith("/refresh")) return json({})
    },
  })
})
