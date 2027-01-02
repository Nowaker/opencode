import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiSessionOptions } from "@opencode-ai/plugin/tui"
import type { Part } from "@opencode-ai/sdk/v2"
import { ENTER, rgb, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import type { NextTurnProfile, NextTurnSource, NextTurnState } from "../../../src/component/prompt/next-turn"
import type { BuiltinTuiPlugin } from "../../../src/feature-plugins/builtins"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const CTRL_O = "\x0f"
const ESC = "\x1b"
const created = 1_700_000_000_000

// A stand-in for the session's owner: it holds the override under a revision, takes a write only against the
// revision it names, and keeps its own receipt of each turn that used it. The real owner and its record
// are the engine's; this only gives the TUI something to show.
function owner(initial?: NextTurnProfile, swap?: { requested?: string; admitted?: string; ran?: string }) {
  const listeners = new Set<(sessionID: string) => void>()
  const writes: (NextTurnProfile | null)[] = []
  const receipts = new Map<string, NextTurnProfile>()
  let revision = 1
  let state: NextTurnState = { sessionID, ownerEpoch: "epoch-1", revision: "1", ...(initial ? { pending: initial } : {}) }
  const next = () => ({ sessionID, ownerEpoch: state.ownerEpoch, revision: String(++revision) })
  const publish = (changed: NextTurnState) => {
    state = changed
    listeners.forEach((listener) => listener(sessionID))
  }
  const source: NextTurnSource = {
    read: async () => state,
    write: async (input) => {
      if (input.revision !== state.revision) throw new Error("The override changed elsewhere; showing the new one.")
      writes.push(input.profile)
      const written = next()
      return (state = input.profile ? { ...written, pending: input.profile } : written)
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    // The owner's own receipts, by session and message: what a part says never counts on its own.
    applied: ({ sessionID: session, messageID }) => {
      const profile = receipts.get(`${session}/${messageID}`)
      return profile && { profile, inputID: "msg_0100", requested: swap?.requested }
    },
  }
  return {
    source,
    writes,
    // The owner says a turn used the override: it drops it and records the event in the transcript.
    use(rig: Rig, messageID: string) {
      const used = state.pending
      if (used) receipts.set(`${sessionID}/${messageID}`, used)
      publish(next())
      const agent = swap?.admitted ?? used?.agent ?? "build"
      rig.emit({
        id: "evt_msg_0100",
        type: "message.updated",
        properties: { sessionID, info: { id: "msg_0100", sessionID, role: "user", agent, model: { providerID: "test", modelID: "model" }, time: { created: created + 15 } } },
      })
      rig.emit({
        id: `evt_${messageID}`,
        type: "message.updated",
        properties: { sessionID, info: { id: messageID, sessionID, role: "user", agent, model: { providerID: "test", modelID: "model" }, time: { created: created + 20 } } },
      })
      const part: Part = {
        id: `prt_${messageID}`,
        sessionID,
        messageID,
        type: "text",
        text: "next turn override used",
        ignored: true,
      }
      rig.emit({ id: `evt_${part.id}`, type: "message.part.updated", properties: { sessionID, part, time: created } })
    },
    // The turn answers the input that used the override.
    answer(rig: Rig) {
      rig.emit({
        id: "evt_msg_0102",
        type: "message.updated",
        properties: { sessionID, info: {
          id: "msg_0102", sessionID, role: "assistant", parentID: "msg_0100", agent: swap?.ran ?? "build", mode: "", modelID: "model", providerID: "test",
          cost: 0, path: { cwd: "", root: "" }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: created + 30 },
        } },
      })
    },
  }
}

// Types into a picker's filter and takes the first match; the filter takes focus a tick after the picker mounts.
async function pick(rig: Rig, title: string, text: string) {
  await rig.until(title, () => rig.frame().includes(title) && rig.filterFocused())
  await rig.press(text)
  await rig.until(`"${text}" filtered`, () => !rig.frame().includes("Session's") && !rig.frame().includes("Not set"))
  await rig.press(ENTER)
}

// The rig's visible agents are build and plan, and agents without a color of their own take the theme's palette in
// order (secondary, accent, ...), so plan is drawn in the theme's accent. Accent must differ from what the text
// would be drawn in otherwise, or a match would prove nothing.
function planColor(rig: Rig) {
  const theme = rig.theme()
  expect(rgb(theme.accent)).not.toEqual(rgb(theme.warning))
  expect(rgb(theme.accent)).not.toEqual(rgb(theme.text))
  expect(rgb(theme.accent)).not.toEqual(rgb(theme.textMuted))
  return rgb(theme.accent)
}

const lines = (frame: string) => frame.split("\n")
const lastText = (frame: string) =>
  lines(frame)
    .filter((line) => line.replace(/[┃│\s]/g, "").length > 0)
    .map((line) => line.trim())

test("an engine without the override shows no Next turn row and nothing in the transcript", async () => {
  await withApp({ width: 120, choices: true }, async (rig) => {
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("the advanced options", () => rig.frame().includes("Advanced options"))
    expect(rig.frame()).not.toContain("Next turn")
    await rig.press(ESC)
    expect(rig.frame()).not.toContain("Next turn override")
  })
})

test("a waiting override is named by Advanced alone: the line keeps the session's own choice, which a click on it edits", async () => {
  const pending = { agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "max" }
  const row = (rig: Rig) => lines(rig.frame()).findLast((line) => line.includes("Build · Model Test"))?.replace(/[┃│█]/g, "").trim()
  await withApp({ width: 120, choices: true, nextTurn: owner(pending).source }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the override", () => /^Build · Model Test {2,}≡ Advanced next turn Plan · test\/other max \^o$/.test(row(rig) ?? ""))
  })
  // Without room for more, what is left says that something is changed, and still opens the options.
  await withApp({ width: 34, choices: true, nextTurn: owner(pending).source }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the mark", () => /^Build · Model Test {2,}≡ …$/.test(row(rig) ?? ""))
    await rig.click("≡ …")
    await rig.until("the options", () => rig.frame().includes("Next turn"))
  })
})

test("the override is set from the modal, waits at the bottom of the transcript, and becomes the used event", async () => {
  const fake = owner()
  await withApp({ width: 120, choices: true, nextTurn: fake.source }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("half-typed thought")
    await rig.press(CTRL_O)
    await rig.until("the Next turn row", () => lines(rig.frame()).some((line) => line.includes("Next turn") && line.includes("Session's choice")))
    await rig.evidence("next-turn-modal-unset")

    await rig.click("Next turn")
    await rig.until("the override's own screen", () => rig.frame().includes("Agent") && rig.frame().includes("Session's agent"))
    await rig.click("Session's agent")
    await pick(rig, "Next turn: agent", "plan")
    await rig.until("the agent saved", () => fake.writes.length === 1 && rig.frame().includes("Session's model"))
    expect(fake.writes).toEqual([{ agent: "plan" }])

    await rig.click("Session's model")
    await pick(rig, "Next turn: model", "Other")
    await rig.until("the model saved", () => fake.writes.length === 2 && rig.frame().includes("Not set"))
    expect(fake.writes[1]).toEqual({ agent: "plan", model: { providerID: "test", modelID: "other" } })

    await rig.click("Not set")
    await pick(rig, "Next turn: variant", "max")
    await rig.until("the variant saved", () => fake.writes.length === 3 && rig.frame().includes("Use the session's choice"))
    expect(fake.writes[2]).toEqual({ agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "max" })

    await rig.press(ESC)
    await rig.until("the advanced options again", () => rig.frame().includes("Advanced options"))
    await rig.press(ESC)
    await rig.until("the dialog to close", () => !rig.frame().includes("Advanced options"))
    // Editing started no turn and left the draft alone.
    expect(rig.draft().input).toBe("half-typed thought")
    await rig.until("the waiting item", () => rig.frame().includes("Next turn override · waiting for the next turn"))
    await rig.until("the summary", () => rig.frame().includes("next turn Plan · test/other max"))
    await rig.evidence("next-turn-pending")
    const shown = lastText(rig.frame())
    const waiting = shown.findIndex((line) => line.includes("waiting for the next turn"))
    expect(waiting).toBeGreaterThan(shown.findIndex((line) => line.includes("second answer")))
    expect(shown[waiting + 1]).toContain("Plan · test/other max")
    // The transcript stays dimmed for a frame after the dialog's text is gone.
    await rig.until("the dimming to lift", () => rig.fg("Plan", "Plan · test/other max")?.join() === planColor(rig).join())
    expect(rig.fg("Plan", "Plan · test/other max")).toEqual(planColor(rig))

    fake.use(rig, "msg_0101")
    await rig.until("the used event", () => rig.frame().includes("Next turn override used"))
    await rig.until("the waiting item to go", () => !rig.frame().includes("waiting for the next turn"))
    await rig.evidence("next-turn-applied")
    expect(rig.frame()).toContain("Plan · test/other max")
    expect(rig.fg("Plan", "Plan · test/other max")).toEqual(planColor(rig))
    expect(rig.frame()).not.toContain("next turn override used")
  })
})

// The dialog's other bindings for up and down (dialog.select.prev/next): one byte each, so a press is one key.
const UP = "\x10"
const DOWN = "\x0e"

/** The Spawn row as a host's own catalog lists it: read-only until the session's owner answers. */
const spawnRow: TuiSessionOptions["rows"][number] = {
  key: "session.spawnModel", scope: "session", label: "Spawn model", value: null, resolved: "inherit", summary: "inherit",
  source: { kind: "caller", label: "" }, changed: false, editable: false,
  details: [{ label: "[coordinator] sessions", value: "Sisyphus - ultraworker · anthropic/claude-opus-5-6 high · rule ml-coordinator-coordinators" }],
}

// A host row that is read-only, as Vibeterm's subtask model is: Enter shows what it is made of.
const readOnly: BuiltinTuiPlugin = {
  id: "test.session-options",
  tui: async (api) => {
    api.sessionOptions.register({
      read: async () => ({
        sessionID,
        rows: [
          {
            key: "session.subtaskModel",
            scope: "session",
            label: "Subtask model",
            value: null,
            resolved: "test/model",
            source: { kind: "rule", label: "from a rule" },
            summary: "test/model · from a rule",
            changed: false,
            editable: false,
            details: [{ label: "Rule", value: "subtasks.model" }],
          },
        ],
      }),
    })
  },
}

test("Escape steps back one screen at a time and closes only from the advanced options", async () => {
  const fake = owner({ model: { providerID: "test", modelID: "other" } })
  await withApp({ width: 120, choices: true, nextTurn: fake.source, plugins: [readOnly] }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("half-typed thought")
    const advanced = () => rig.frame().includes("Advanced options")
    const nextTurn = () => rig.frame().includes("Session's agent") && !rig.frame().includes("Next turn: ") && !advanced()
    // Each screen is told apart by what only it shows; Escape must land on it, and Enter there must reopen the
    // screen it came back from, which proves the cursor came back to that row.
    const screens = {
      autoReturn: () => rig.frame().includes("Auto-return") && !rig.frame().includes("Auto-switch") && rig.frame().includes("Inherit"),
      agent: () => rig.frame().includes("Next turn: agent"),
      model: () => rig.frame().includes("Next turn: model"),
      variant: () => rig.frame().includes("Next turn: variant"),
      readOnly: () => rig.frame().includes("Subtask model (read-only)") && rig.frame().includes("subtasks.model"),
    }
    const roundTrip = async (name: keyof typeof screens, back: string, landed: () => boolean) => {
      await rig.press(ENTER)
      await rig.until(name, screens[name])
      await rig.press(ESC)
      await rig.until(`${back} after Escape`, landed)
      await rig.press(ENTER)
      await rig.until(`${name} again, from the row Escape came back to`, screens[name])
      await rig.press(ESC)
      await rig.until(`${back} again`, landed)
    }

    await rig.press(CTRL_O)
    await rig.until("the advanced options", () => advanced() && rig.frame().includes("Subtask model"))

    await rig.press(DOWN)
    await rig.press(DOWN)
    await roundTrip("autoReturn", "the advanced options", advanced)

    // The next-turn override: each part's choices step back to its screen, and its screen to the options.
    await rig.press(DOWN)
    await rig.press(ENTER)
    await rig.until("the Next turn screen", nextTurn)
    await rig.until("its variant row", () => rig.frame().includes("Not set"))
    await roundTrip("agent", "the Next turn screen", nextTurn)
    await rig.press(DOWN)
    await roundTrip("model", "the Next turn screen", nextTurn)
    await rig.press(DOWN)
    await roundTrip("variant", "the Next turn screen", nextTurn)
    await rig.press(ESC)
    await rig.until("the advanced options from the Next turn screen", advanced)
    await rig.press(ENTER)
    await rig.until("the Next turn screen again, from its row", nextTurn)
    await rig.press(ESC)
    await rig.until("the advanced options again", advanced)

    // A read-only row's view: from Next turn, Up past the first row wraps to it, the last.
    await rig.press(UP)
    await rig.press(UP)
    await rig.press(UP)
    await rig.press(UP)
    await roundTrip("readOnly", "the advanced options", advanced)

    // Only here does Escape close the modal, and it leaves the draft and the override alone.
    await rig.press(ESC)
    await rig.until("the modal to close", () => !advanced() && !rig.frame().includes("Subtask model"))
    expect(rig.draft().input).toBe("half-typed thought")
    expect(fake.writes).toEqual([])
  })
})

test("a model default opened before the owner answered says Loading, then becomes its editor or its read-only view", async () => {
  const catalog: TuiSessionOptions = { sessionID, rows: [spawnRow] }
  const answer = (state: NonNullable<NonNullable<TuiSessionOptions["extensions"]>["modelDefaults"]>["state"]): TuiSessionOptions =>
    ({ ...catalog, extensions: { modelDefaults: { version: 1, state } } })
  let owner = Promise.withResolvers<TuiSessionOptions>()
  const plugin: BuiltinTuiPlugin = {
    id: "test.late-owner",
    tui: async (api) => {
      api.sessionOptions.register({
        read: async () => catalog,
        readModelDefaults: () => owner.promise,
        writeModelDefault: async () => ({ kind: "conflict", error: "owner_changed" }),
      })
    },
  }
  await withApp({ width: 120, choices: true, plugins: [plugin] }, async (rig) => {
    await rig.ready("second answer")
    const openRow = async () => {
      await rig.press(CTRL_O)
      await rig.until("the Spawn row", () => rig.filterFocused() && rig.frame().includes("Advanced options") && rig.frame().includes("Spawn model"))
      await rig.click("Spawn model")
      await rig.until("Loading", () => rig.frame().includes("Loading…") && !rig.frame().includes("read-only"))
    }
    await openRow()
    owner.resolve(answer({ kind: "ready", ownerEpoch: "a", revision: "0", rows: [{
      key: "session.spawnModel", stored: null, resolved: { profile: null, label: "test/model", source: { kind: "caller", label: "this session's model" } },
      agents: [], models: [{ id: "test/model", label: "Model", variants: [] }],
    }] }))
    await rig.until("the editor", () => rig.frame().includes("Choose a model") && !rig.frame().includes("Loading…"))
    // A saved choice does not reach coordinators where the host has a rule for them.
    expect(rig.frame()).toContain("[coordinator] sessions: ")
    expect(rig.frame()).toContain("rule ml-coordinator-coordinators")
    await rig.press(ESC)
    await rig.until("the advanced options", () => rig.frame().includes("Advanced options"))
    await rig.press(ESC)
    await rig.until("the modal to close", () => !rig.frame().includes("Spawn model"))

    owner = Promise.withResolvers<TuiSessionOptions>()
    await openRow()
    owner.resolve(answer({ kind: "unsupported", reason: "owner-unavailable" }))
    await rig.until("the read-only view", () => rig.frame().includes("Spawn model (read-only)"))
    expect(rig.frame()).not.toContain("Restart this tab")
    expect(rig.frame()).toContain("This session's tab isn't answering, so nothing can be changed now")
    // A long detail is wrapped under its label, which stays whole.
    const lines = rig.frame().split("\n")
    const label = lines.findIndex((line) => line.trimEnd().endsWith("[coordinator] sessions"))
    expect(lines[label + 1]).toContain("  Sisyphus - ultraworker · anthropic/claude-opus-5-6 high · rule")
    expect(lines[label + 2]).toContain("  ml-coordinator-coordinators")

    // An owner's answer this tab is too old to read safely: the view says what makes the row editable.
    await rig.press(ESC)
    await rig.press(ESC)
    await rig.until("the modal to close for the older tab", () => !rig.frame().includes("Spawn model"))
    owner = Promise.withResolvers<TuiSessionOptions>()
    await openRow()
    owner.resolve(answer({ kind: "unsupported", reason: "older-engine" }))
    await rig.until("the restart hint", () =>
      rig.frame().includes("Spawn model (read-only)") && rig.frame().includes("Restart this tab to edit"))

    // A permission takes the prompt away, and the owner's answer with it: the row settles without one.
    await rig.press(ESC)
    await rig.press(ESC)
    await rig.until("the modal to close for the permission", () => !rig.frame().includes("Spawn model"))
    owner = Promise.withResolvers<TuiSessionOptions>()
    await openRow()
    rig.emit({
      id: "evt_asked",
      type: "permission.asked",
      properties: { id: "per_1", sessionID, permission: "bash", patterns: ["ls"], metadata: { command: "ls" }, always: [] },
    })
    await rig.until("Loading to end", () => rig.frame().includes("Spawn model (read-only)") && !rig.frame().includes("Loading…"))
    await rig.press(ESC)
    await rig.press(ESC)
    await rig.until("the modal to close again", () => !rig.frame().includes("Spawn model"))
    rig.emit({ id: "evt_answered", type: "permission.replied", properties: { sessionID, requestID: "per_1", reply: "once" } })
    await rig.until("the prompt again", () => rig.api.prompt.snapshot().ready)

    // Leaving while it loads stays where the user went.
    owner = Promise.withResolvers<TuiSessionOptions>()
    await openRow()
    await rig.press(ESC)
    await rig.until("the advanced options again", () => rig.frame().includes("Advanced options"))
    owner.resolve(answer({ kind: "ready", ownerEpoch: "b", revision: "0", rows: [{
      key: "session.spawnModel", stored: null, resolved: { profile: null, label: "late answer", source: { kind: "caller", label: "" } }, agents: [], models: [],
    }] }))
    // The answer reached the modal, which shows a row its owner reports in that owner's words.
    await rig.until("the late answer in the list", () => rig.frame().includes("Advanced options") && rig.frame().includes("late answer"))
  })
})

test.each([
  ["used", "session", "≡ Advanced session spawn model ^o"],
  ["not used", "agent-pin", "≡ Advanced session spawn model not used ^o"],
] as const)("the prompt line names a saved spawn default that is %s here, as its owner says", async (_name, kind, line) => {
  const plugin: BuiltinTuiPlugin = {
    id: "test.saved-spawn",
    tui: async (api) => {
      api.sessionOptions.register({
        // The host's own catalog knows only that something is saved.
        read: async () => ({ sessionID, rows: [spawnRow], advanced: { customized: { "session.spawnModel": kind === "session" ? "muted" : "active" } } }),
        readModelDefaults: async () => ({
          sessionID,
          rows: [spawnRow],
          advanced: { customized: {} },
          extensions: { modelDefaults: { version: 1, state: { kind: "ready", ownerEpoch: "a", revision: "1", rows: [{
            key: "session.spawnModel", stored: { agent: null, model: "test/model", variant: null },
            resolved: { profile: null, label: "test/model", source: { kind, label: "" } }, agents: [], models: [],
          }] } } },
        }),
      })
    },
  }
  await withApp({ width: 120, choices: true, plugins: [plugin] }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the summary", () => rig.frame().includes(line))
  })
})

test("a saved spawn model dropped from another client leaves the prompt line with the next read of the catalog", async () => {
  let saved = true
  const plugin: BuiltinTuiPlugin = {
    id: "test.dropped-spawn",
    tui: async (api) => {
      api.sessionOptions.register({
        read: async () => ({ sessionID, rows: [spawnRow], advanced: { customized: saved ? { "session.spawnModel": "active" } : {} } }),
        // The owner is asked again only when the modal opens, so its last answer still names the saved model.
        readModelDefaults: async () => ({
          sessionID,
          rows: [spawnRow],
          extensions: { modelDefaults: { version: 1, state: { kind: "ready", ownerEpoch: "a", revision: "1", rows: [{
            key: "session.spawnModel", stored: { agent: null, model: "test/model", variant: null },
            resolved: { profile: null, label: "test/model", source: { kind: "session", label: "" } }, agents: [], models: [],
          }] } } },
        }),
      })
    },
  }
  await withApp({ width: 120, choices: true, plugins: [plugin] }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the summary", () => rig.frame().includes("≡ Advanced session spawn model ^o"))
    saved = false
    await rig.press(CTRL_O)
    await rig.until("the advanced options", () => rig.frame().includes("Advanced options"))
    await rig.press(ESC)
    await rig.until("the summary to go", () => !rig.frame().includes("Advanced options") && !rig.frame().includes("≡ Advanced"))
  })
})

test("the read-only subtask row becomes the owner's list once it answers, and the prompt line counts the picks", async () => {
  type Models = NonNullable<NonNullable<TuiSessionOptions["extensions"]>["subtaskModels"]>
  const subtaskRow = { ...spawnRow, key: "session.subtaskModel", label: "Subtask model" }
  let picks = 0
  const catalog = (): TuiSessionOptions =>
    ({ sessionID, rows: [subtaskRow], advanced: { customized: picks > 0 ? { "session.subtaskModel": "active" } : {} } })
  const answer = (state: Models["state"], changed?: number): TuiSessionOptions =>
    ({ ...catalog(), extensions: { subtaskModels: { version: 1, state, ...(changed === undefined ? {} : { changed }) } } })
  const ready = (): Models["state"] => ({
    kind: "ready", ownerEpoch: "a", revision: String(picks), otherPicks: 0, models: [{ id: "test/other", label: "Other", variants: [] }],
    rows: ["deep", "quick"].map((name) => ({
      kind: "category", name, setting: { model: "test/model", variant: null }, pickUsable: true,
      pick: picks > 0 ? { model: "test/other", variant: null } : null,
    })),
  })
  let read = Promise.withResolvers<TuiSessionOptions>()
  const plugin: BuiltinTuiPlugin = {
    id: "test.subtask-models",
    tui: async (api) => {
      api.sessionOptions.register({
        read: async () => catalog(),
        readSubtaskModels: () => read.promise,
        writeSubtaskModels: async (input) => {
          picks = input.targets.length
          return { kind: "ready", catalog: answer(ready(), picks) }
        },
      })
    },
  }
  await withApp({ width: 120, choices: true, plugins: [plugin] }, async (rig) => {
    await rig.ready("second answer")
    const openRow = async () => {
      await rig.press(CTRL_O)
      await rig.until("the Subtask row", () => rig.filterFocused() && rig.frame().includes("Advanced options") && rig.frame().includes("Subtask model"))
      await rig.click("Subtask model")
      await rig.until("Loading", () => rig.frame().includes("Loading…") && !rig.frame().includes("read-only"))
    }
    await openRow()
    read.resolve(answer({ kind: "unsupported", reason: "older-engine" }))
    await rig.until("the restart hint", () =>
      rig.frame().includes("Subtask model (read-only)") && rig.frame().includes("Restart this tab to edit"))
    await rig.press(ESC)
    await rig.press(ESC)
    await rig.until("the modal to close", () => !rig.frame().includes("Subtask model"))

    // The earlier answer is no reason to open read-only while the owner is asked again.
    read = Promise.withResolvers<TuiSessionOptions>()
    await openRow()
    read.resolve(answer(ready()))
    await rig.until("the owner's list", () => rig.frame().includes("All rows") && rig.frame().includes("quick"))
    await rig.click("All rows")
    await rig.until("the models", () => rig.frame().includes("Subtask models: all rows"))
    await rig.click("Other")
    await rig.until("the list with both set", () => rig.frame().includes("Clear all") && rig.frame().includes("2 picks"))
    await rig.press(ESC)
    await rig.until("the count in the advanced options", () => rig.frame().includes("Advanced options") && rig.frame().includes("2 of 2 picked"))
    await rig.press(ESC)
    await rig.until("the prompt line", () => rig.frame().includes("≡ Advanced session subtask models 2 ^o"))
  })
})

test("a used override says when, as footer.time selects", async () => {
  for (const [time, line] of [["user", /Next turn override used · .*\d\d:\d\d:\d\d/], ["assistant", /Next turn override used *$/m]] as const) {
    const fake = owner({ agent: "plan" })
    const config = { datetime_format: { time: "HH:mm:ss" }, footer: { time } }
    await withApp({ width: 120, choices: true, nextTurn: fake.source, config }, async (rig) => {
      await rig.ready("second answer")
      fake.use(rig, "msg_0101")
      await rig.until("the used event", () => line.test(rig.frame()))
    })
  }
})

test("Clear drops the override through the owner and the waiting item goes", async () => {
  const fake = owner({ agent: "plan" })
  await withApp({ width: 120, choices: true, nextTurn: fake.source }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the waiting item", () => rig.frame().includes("waiting for the next turn"))
    await rig.press(CTRL_O)
    await rig.until("the Next turn row", () => lines(rig.frame()).some((line) => line.includes("Next turn") && line.includes("until used")))
    // The row leads with the agent in its color; the status words are muted, never the warning color an agent can have.
    expect(rgb(rig.theme().textMuted)).not.toEqual(rgb(rig.theme().warning))
    expect(rig.fg("Plan", "until used")).toEqual(planColor(rig))
    expect(rig.fg("until used")).toEqual(rgb(rig.theme().textMuted))
    await rig.click("Next turn", "until used")
    await rig.until("Clear", () => rig.frame().includes("Use the session's choice"))
    await rig.click("Clear")
    await rig.until("the modal again", () => rig.frame().includes("Advanced options") && rig.frame().includes("Session's choice"))
    expect(fake.writes).toEqual([null])
    await rig.press(ESC)
    await rig.until("the waiting item to go", () => !rig.frame().includes("waiting for the next turn"))
  })
})

test.each([
  ["shortened", "next turn Hephaestus · test/other max", "Hephaestus · test/other max"],
  ["none", "next turn agent changed · test/other max", "Agent changed · test/other max"],
] as const)("agent_display.notices %s names the override's agent alike in the summary and the notice", async (name, summary, notice) => {
  const fake = owner({ agent: "Hephaestus - Deep Agent", model: { providerID: "test", modelID: "other" }, variant: "max" })
  const config = { agent_display: { notices: { name } } }
  await withApp({ width: 120, choices: true, nextTurn: fake.source, config }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the summary", () => rig.frame().includes(summary))
    await rig.until("the waiting item", () => rig.frame().includes(notice))
    expect(rig.frame()).not.toContain("Deep Agent")
    // The row in the dialog is where the agent is picked, so it keeps the full name.
    await rig.press(CTRL_O)
    await rig.until("the Next turn row", () => rig.frame().includes("Hephaestus - Deep Agent"))
    await rig.press(ESC)
    fake.use(rig, "msg_0101")
    await rig.until("the used event", () => rig.frame().includes("Next turn override used") && rig.frame().includes(notice))
  })
})

const HEPHAESTUS = "Hephaestus - Deep Agent"
const SISYPHUS = "Sisyphus - ultraworker"
const model = { model: { providerID: "test", modelID: "other" }, variant: "max" }

test.each([
  ["full", { agent: HEPHAESTUS }, "Sisyphus - Ultraworker (asked for: Hephaestus - Deep Agent) · test/other max"],
  ["shortened", { agent: HEPHAESTUS }, "Sisyphus (asked for: Hephaestus) · test/other max"],
  ["none", { agent: HEPHAESTUS }, "Another agent than the one asked for · test/other max"],
  ["shortened", {}, "Sisyphus (session's agent: Hephaestus) · test/other max"],
  ["none", {}, "Another agent than the session's · test/other max"],
] as const)("a used override the engine ran on another agent says so, names %s, override %o", async (name, agent, notice) => {
  const fake = owner({ ...agent, ...model }, { requested: HEPHAESTUS, admitted: HEPHAESTUS, ran: SISYPHUS })
  await withApp({ width: 120, nextTurn: fake.source, config: { agent_display: { notices: { name } } } }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the waiting item", () => rig.frame().includes("waiting for the next turn"))
    fake.use(rig, "msg_0101")
    fake.answer(rig)
    await rig.until("the used event", () => rig.frame().includes("Next turn override used") && rig.frame().includes(notice))
  })
})

test("a used override names the agent that answered, not the one picked when the prompt was stored", async () => {
  const fake = owner({ agent: HEPHAESTUS, ...model }, { requested: HEPHAESTUS, admitted: SISYPHUS, ran: "plan" })
  await withApp({ width: 120, nextTurn: fake.source }, async (rig) => {
    await rig.ready("second answer")
    fake.use(rig, "msg_0101")
    await rig.until("the applied override before a step answers", () => {
      const shown = lastText(rig.frame())
      const at = shown.findIndex((line) => line.includes("Next turn override used"))
      return at >= 0 && shown[at + 1]?.includes("Hephaestus - Deep Agent · test/other max")
    })
    fake.answer(rig)
    await rig.until("the agent that answered", () => rig.frame().includes("Plan (asked for: Hephaestus - Deep Agent) · test/other max"))
    expect(rig.frame()).not.toContain("Sisyphus - Ultraworker (asked for:")
  })
})
