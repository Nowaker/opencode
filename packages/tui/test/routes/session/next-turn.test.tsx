import { expect, setDefaultTimeout, test } from "bun:test"
import type { Part } from "@opencode-ai/sdk/v2"
import { ENTER, rgb, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import type { NextTurnProfile, NextTurnSource, NextTurnState } from "../../../src/component/prompt/next-turn"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const CTRL_O = "\x0f"
const ESC = "\x1b"
const created = 1_700_000_000_000

// A stand-in for the session's owner: it holds the override under a revision, takes a write only against the
// revision it names, and keeps its own receipt of each turn that used it. The real owner and its record
// are the engine's; this only gives the TUI something to show.
function owner(initial?: NextTurnProfile) {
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
    applied: ({ sessionID: session, messageID }) => receipts.get(`${session}/${messageID}`),
  }
  return {
    source,
    writes,
    // The owner says a turn used the override: it drops it and records the event in the transcript.
    use(rig: Rig, messageID: string) {
      const used = state.pending
      if (used) receipts.set(`${sessionID}/${messageID}`, used)
      publish(next())
      rig.emit({
        id: `evt_${messageID}`,
        type: "message.updated",
        properties: { sessionID, info: { id: messageID, sessionID, role: "user", agent: "build", model: { providerID: "test", modelID: "model" }, time: { created: created + 20 } } },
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
  }
}

// Types into a picker's filter and takes the first match; the filter takes focus a tick after the picker mounts.
async function pick(rig: Rig, title: string, text: string) {
  await rig.until(title, () => rig.frame().includes(title) && rig.filterFocused())
  await rig.press(text)
  await rig.until(`"${text}" filtered`, () => !rig.frame().includes("Session's") && !rig.frame().includes("Model's default"))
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
    await rig.until("the override", () => /^Build · Model Test {2,}≡ Advanced next turn Plan · test\/other max ctrl\+o$/.test(row(rig) ?? ""))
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
    await rig.until("the model saved", () => fake.writes.length === 2 && rig.frame().includes("Model's default"))
    expect(fake.writes[1]).toEqual({ agent: "plan", model: { providerID: "test", modelID: "other" } })

    await rig.click("Model's default")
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
