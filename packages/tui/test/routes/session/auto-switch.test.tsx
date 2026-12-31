import { expect, setDefaultTimeout, test } from "bun:test"
import { json } from "../../fixture/tui-sdk"
import { ENTER, autoSwitchPath, rgb, sessionID, withApp } from "../../fixture/apply-revert"

type Rig = Parameters<Parameters<typeof withApp>[1]>[0]
import type { AutoSwitchStatus } from "../../../src/component/prompt/auto-switch"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const opus = { agent: "build", providerID: "anthropic", modelID: "claude-opus-5-5", variant: "high" }
const sol = { agent: "build", providerID: "openai", modelID: "sol", variant: "xhigh" }

function status(patch: Partial<AutoSwitchStatus> = {}): AutoSwitchStatus {
  return {
    version: 1,
    sessionID,
    availability: "available",
    ownerEpoch: "epoch-1",
    revision: 3,
    preference: "inherit",
    enabled: true,
    reason: "default-on",
    returnPending: false,
    preferred: opus,
    effective: opus,
    ...patch,
  }
}

const line = (frame: string, text: string) => frame.split("\n").find((row) => row.includes(text)) ?? ""
// The row under the composer that holds the agent and model, and where a save's notice shows.
const metaRow = (frame: string) => line(frame, "Build · Model Test")
// The session's own auto-switch state is a row under "This session" in the advanced options modal, which
// ctrl+o opens; the rows under "This prompt" carry the next prompt's choice instead.
const sessionRow = (frame: string, label: string) => {
  const lines = frame.split("\n")
  const from = lines.findIndex((row) => row.includes("This session"))
  return from === -1 ? "" : (lines.slice(from + 1).find((row) => row.includes(label)) ?? "")
}
const switchRow = (frame: string) => sessionRow(frame, "Auto-switch")
const returnRow = (frame: string) => sessionRow(frame, "Auto-return")
const CTRL_O = "\x0f"
const ESC = "\x1b"

/** The engine's update of the session's row; what `patch` leaves out stays as it is. */
function rowUpdate(rig: Rig, patch: Partial<NonNullable<ReturnType<Rig["api"]["state"]["session"]["get"]>>>) {
  const info = { ...rig.api.state.session.get(sessionID)!, ...patch }
  rig.emit({ id: `evt_row_${crypto.randomUUID()}`, type: "session.updated", properties: { sessionID, info } })
}

// Picks `value` for the session row showing `shown`: a click opens its choices, typing filters them.
async function choose(rig: Rig, row: "Auto-switch" | "Auto-return", shown: string, value: "Inherit" | "On" | "Off") {
  // The list scrolls into place and focuses its filter a tick after it shows; a click before that can miss the row.
  await rig.until("the options to settle", rig.filterFocused)
  await rig.click(row, shown)
  await rig.until(`the ${row} choices`, () => rig.filterFocused() && rig.frame().includes("Inherit") && !rig.frame().includes("This session"))
  await rig.press(value)
  await rig.press(ENTER)
}

test("the toggle beside the model saves through the owner, shows Saving, and keeps the draft", async () => {
  const server = { status: status() }
  await withApp({ width: 100, autoSwitch: () => json(server.status) }, async (rig) => {
    await rig.ready("second answer")
    // Nothing differs from the defaults, so the prompt shows no summary and the session's state stays out of sight.
    expect(rig.frame()).not.toContain("≡ Advanced")
    rig.setDraft("half-typed thought")
    await rig.press(CTRL_O)
    await rig.until("the session row", () => switchRow(rig.frame()).includes("On · default"))
    // An owner that reports no automatic return gets no auto-return row, and the rest still works.
    expect(returnRow(rig.frame())).toBe("")

    const saved = rig.gate(autoSwitchPath)
    await choose(rig, "Auto-switch", "On · default", "Off")
    await rig.until("the save to reach the owner", () => rig.posts(autoSwitchPath, "PUT") === 1)
    expect(rig.bodies(autoSwitchPath, "PUT")).toEqual([
      { action: "set-preference", preference: "off", ownerEpoch: "epoch-1", revision: 3 },
    ])
    await rig.until("Saving with the acknowledged value", () => switchRow(rig.frame()).includes("On · Saving..."))

    server.status = status({ preference: "off", enabled: false, reason: "session-off", revision: 4 })
    saved.resolve(json(server.status))
    await rig.until("the owner's acknowledgement", () => /Off\s*$/.test(switchRow(rig.frame()).trimEnd()))
    expect(switchRow(rig.frame())).not.toContain("Saving")
    await rig.press(ESC)
    // A choice of the session's own now differs from what it gets by itself, so the summary names it.
    await rig.until("the summary", () => rig.frame().includes("≡ Advanced session auto-switch off"))
    expect(rig.draft().input).toBe("half-typed thought")
  })
})

test("a stale save shows the owner's current state and says it was not saved", async () => {
  await withApp({ width: 100, autoSwitch: () => json(status()) }, async (rig) => {
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("the session row", () => switchRow(rig.frame()).includes("On · default"))
    const saved = rig.gate(autoSwitchPath)
    await choose(rig, "Auto-switch", "On · default", "Off")
    await rig.until("the save to reach the owner", () => rig.posts(autoSwitchPath, "PUT") === 1)
    saved.resolve(json(status({ revision: 5, reason: "rule-on" }), { status: 409 }))
    await rig.until("the owner's current state", () => switchRow(rig.frame()).includes("On · by rule"))
    await rig.press(ESC)
    await rig.until("the conflict", () => metaRow(rig.frame()).includes("Not saved: changed elsewhere"))
  })
})

test("/auto-switch toggles from the keyboard without sending a prompt", async () => {
  await withApp({ width: 100, autoSwitch: () => json(status({ enabled: false, reason: "rule-off" })) }, async (rig) => {
    await rig.ready("second answer")
    // The composer keeps its text across the tests in this file; a slash command starts an empty one.
    rig.setDraft("")
    const saved = rig.gate(autoSwitchPath)
    await rig.press("/auto-switch")
    await rig.until("the slash command", () => rig.frame().includes("Toggle auto-switch"))
    await rig.press(ENTER)
    await rig.until("the save to reach the owner", () => rig.posts(autoSwitchPath, "PUT") === 1)
    expect(rig.bodies(autoSwitchPath, "PUT")).toEqual([
      { action: "set-preference", preference: "on", ownerEpoch: "epoch-1", revision: 3 },
    ])
    saved.resolve(json(status({ preference: "on", reason: "session-on", revision: 4 })))
    await rig.until("the summary", () => rig.frame().includes("≡ Advanced session auto-switch on"))
    await rig.press(CTRL_O)
    await rig.until("the owner's acknowledgement", () => /On\s*$/.test(switchRow(rig.frame()).trimEnd()))
    expect(rig.draft().input).toBe("")
  })
})

test("an engine without the capability shows unsupported, explains it, and is never sent a session route", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("the session row", () => switchRow(rig.frame()).includes("unsupported"))
    await choose(rig, "Auto-switch", "unsupported", "Off")
    await rig.until("the reason", () => rig.frame().includes("Auto-switch needs a newer engine"))
    rig.api.keymap.dispatchCommand("session.auto_switch.toggle")
    expect(rig.posts(autoSwitchPath, "GET") + rig.posts(autoSwitchPath, "PUT")).toBe(0)
  })
})

test("an alternate in use shows both routes, returns on click, and leaves the composer's pick alone", async () => {
  const server = { status: status({ reason: "alternate-active", effective: sol }) }
  await withApp({ width: 100, autoSwitch: () => json(server.status) }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the alternate", () =>
      rig.frame().includes("Using sol xhigh (preferred: claude-opus-5-5 high)  Return to preferred"),
    )
    const saved = rig.gate(autoSwitchPath)
    await rig.click("Return to preferred")
    await rig.until("the return to reach the owner", () => rig.posts(autoSwitchPath, "PUT") === 1)
    expect(rig.bodies(autoSwitchPath, "PUT")).toEqual([{ action: "return-to-preferred", ownerEpoch: "epoch-1", revision: 3 }])
    await rig.until("the pending return", () => rig.frame().includes("returning at next step"))
    server.status = status({ reason: "return-pending", returnPending: true, effective: sol, revision: 4 })
    saved.resolve(json(server.status))
    await rig.until("the acknowledged return", () => !metaRow(rig.frame()).includes("Saving"))
    expect(rig.frame()).toContain("Using sol xhigh (preferred: claude-opus-5-5 high)  returning at next step")
    expect(rig.frame()).not.toContain("Return to preferred")
    expect(metaRow(rig.frame())).toContain("Build · Model Test")
  })
})

test("session.updated rereads the owner's status", async () => {
  const server = { status: status() }
  await withApp({ width: 100, autoSwitch: () => json(server.status) }, async (rig) => {
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("the session row", () => switchRow(rig.frame()).includes("On · default"))
    server.status = status({ enabled: false, reason: "pinned", revision: 4 })
    rig.updated(undefined)
    await rig.until("the reread", () => switchRow(rig.frame()).includes("Off · pinned"))
    await choose(rig, "Auto-switch", "Off · pinned", "On")
    await rig.until("the reason", () => rig.frame().includes("This session's route is pinned"))
    expect(rig.posts(autoSwitchPath, "PUT")).toBe(0)
  })
})

test("an open session asks for its options again only when something they depend on changed", async () => {
  const server = { status: status() }
  await withApp({ width: 100, autoSwitch: () => json(server.status) }, async (rig) => {
    const reads = { count: 0 }
    rig.api.sessionOptions.register({
      read: async () => {
        reads.count++
        return { sessionID, rows: [] }
      },
    })
    await rig.ready("second answer")
    // The dialog shows when the owner's status has arrived; opening it asks once more.
    await rig.press(CTRL_O)
    await rig.until("the session row", () => switchRow(rig.frame()).includes("On · default"))
    const update = (vibeterm: Record<string, unknown>) => rowUpdate(rig, { metadata: { vibeterm } })
    // `detail` is what the row says by then, which shows that the status asked for after the update was taken in.
    const shows = async (vibeterm: Record<string, unknown>, detail: string, patch: Partial<AutoSwitchStatus>) => {
      server.status = status(patch)
      update(vibeterm)
      await rig.until(detail, () => switchRow(rig.frame()).includes(detail))
    }
    const asked = async (text: string, before: number) => {
      await rig.until(text, () => reads.count > before)
      expect(reads.count).toBe(before + 1)
    }

    // What every model step does to the row, and what a turn does to the status, leave the options as they are.
    const start = reads.count
    await shows({ lastExecution: { at: 1 }, continuationOrder: { at: 1 } }, "busy", { reason: "busy" })
    await shows({ lastExecution: { at: 2 }, continuationOrder: { at: 2 } }, "On · default", {})
    // Moving to another route in the middle of a turn, and back, raises the revision on both and changes no choice.
    const claimed = { sessionId: sessionID, revision: 4, preference: "inherit" }
    await shows({ autoSwitch: claimed, autoSwitchEpisode: { state: "claimed" } }, "busy", { reason: "busy", revision: 4 })
    await shows({ autoSwitch: { ...claimed, revision: 5 }, autoSwitchEpisode: { state: "returned" } }, "On · default", { revision: 5 })
    expect(reads.count).toBe(start)

    update({ lastExecution: { at: 4 }, priority: { value: "low" } })
    await asked("a saved priority to be read", start)
    await shows({ lastExecution: { at: 5 }, priority: { value: "low" } }, "Off · by rule", { enabled: false, reason: "rule-off", revision: 5 })
    await asked("a changed rule to be read", start + 1)
    server.status = status({ enabled: false, reason: "rule-off", preference: "off", revision: 6 })
    update({ priority: { value: "low" } })
    await asked("a saved choice alone to be read", start + 2)
    update({})
    await asked("a removed priority to be read", start + 3)
    // The two things on the row that a settings rule can match.
    rowUpdate(rig, { title: "[coordinator] renamed" })
    await asked("a new title to be read", start + 4)
    rowUpdate(rig, { directory: "/somewhere/else" })
    await asked("a new directory to be read", start + 5)
    // Another process took the session over, or the connection to this one was lost for a while.
    server.status = status({ enabled: false, reason: "rule-off", preference: "off", revision: 6, ownerEpoch: "epoch-2" })
    rowUpdate(rig, {})
    await asked("a new owner to be asked", start + 6)
    rig.emit({ id: "evt_reconnected", type: "server.connected", properties: {} })
    await asked("the options to be read after a reconnect", start + 7)
  })
})

test("options read before the owner answered are read once more when it does", async () => {
  const server = { answer: () => new Response(null, { status: 503 }) }
  await withApp({ width: 100, autoSwitch: () => server.answer() }, async (rig) => {
    const reads = { count: 0 }
    rig.api.sessionOptions.register({ read: async () => (reads.count++, { sessionID, rows: [] }) })
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("no answer", () => switchRow(rig.frame()).includes("unavailable"))
    const before = reads.count
    server.answer = () => json(status())
    rowUpdate(rig, {})
    await rig.until("the read after the answer", () => reads.count > before)
    await rig.until("the answer", () => switchRow(rig.frame()).includes("On · default"))
    expect(reads.count).toBe(before + 1)
  })
})

test("a change that arrives while this tab saves an option waits for the save, whose answer is kept", async () => {
  await withApp({ width: 100, autoSwitch: () => json(status()) }, async (rig) => {
    const reads = { count: 0 }
    const priority = (resolved: string) => ({ sessionID, rows: [{
      key: "session.priority", scope: "session" as const, label: "Priority", value: resolved.toLowerCase(), resolved, summary: resolved,
      source: { kind: "session" as const, label: "this session" }, changed: false, editable: true,
      choices: [{ value: "normal", label: "Normal" }, { value: "low", label: "Low" }],
    }] })
    const owner = { later: Promise.resolve(priority("Normal")), save: Promise.withResolvers<ReturnType<typeof priority>>(), asked: false }
    rig.api.sessionOptions.register({
      read: async () => (reads.count++, owner.later),
      write: () => {
        owner.asked = true
        return owner.save.promise
      },
    })
    const pending = Promise.withResolvers<ReturnType<typeof priority>>()
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("the row", () => rig.filterFocused() && sessionRow(rig.frame(), "Priority").includes("Normal") && switchRow(rig.frame()).includes("On"))
    await rig.click("Priority", "Normal")
    await rig.until("its choices", () => rig.filterFocused() && rig.frame().includes("Low") && !rig.frame().includes("This session"))
    await rig.press("Low")
    await rig.press(ENTER)
    await rig.until("the save", () => owner.asked)
    if (!rig.frame().includes("This session")) await rig.press(CTRL_O)
    const before = reads.count

    rowUpdate(rig, { title: "Renamed while saving" })
    await rig.until("the update", () => rig.api.state.session.get(sessionID)?.title === "Renamed while saving")
    expect(reads.count).toBe(before)

    // The read after the save gets no answer here, so what shows is the save's own.
    owner.later = pending.promise
    owner.save.resolve(priority("Low"))
    await rig.until("the save's answer", () => sessionRow(rig.frame(), "Priority").includes("Low"))
    await rig.until("the read that waited", () => reads.count === before + 1)
    pending.resolve(priority("Low"))
  })
})

test("a prompt that a permission request took away does not ask as well after a reconnect", async () => {
  await withApp({ width: 100, autoSwitch: () => json(status()) }, async (rig) => {
    const reads = { count: 0 }
    rig.api.sessionOptions.register({ read: async () => (reads.count++, { sessionID, rows: [] }) })
    await rig.ready("second answer")
    const permission = { id: "per_options", sessionID, permission: "bash", patterns: ["true"], metadata: {}, always: [] }
    rig.emit({ id: "evt_asked", type: "permission.asked", properties: permission })
    await rig.until("the request", () => rig.frame().includes("Permission required"))
    rig.emit({ id: "evt_replied", type: "permission.replied", properties: { sessionID, requestID: permission.id, reply: "once" } })
    await rig.until("the prompt", () => !rig.frame().includes("Permission required") && rig.api.prompt.snapshot().visible)
    // The dialog shows the row when the new prompt has the owner's status too, so its own reads are done.
    await rig.press(CTRL_O)
    await rig.until("the session row", () => switchRow(rig.frame()).includes("On · default"))
    const before = reads.count
    rig.emit({ id: "evt_reconnected", type: "server.connected", properties: {} })
    await rig.until("the read", () => reads.count > before)
    expect(reads.count).toBe(before + 1)
  })
})

test("what another tab saved shows with the row's next update, and a changed setting when the turn ends", async () => {
  const owner = { priority: "Normal", rule: "Off · rule: demos" }
  await withApp({ width: 100, autoSwitch: () => json(status()) }, async (rig) => {
    const reads = { count: 0 }
    const row = (key: string, label: string, summary: string) => ({
      key, scope: "session" as const, label, value: null, resolved: summary, summary,
      source: { kind: "default" as const, label: "default" }, changed: false, editable: true,
    })
    rig.api.sessionOptions.register({
      read: async () => {
        reads.count++
        return { sessionID, rows: [row("session.priority", "Priority", owner.priority), row("session.spawnModel", "Spawn model", owner.rule)] }
      },
    })
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("the rows", () =>
      sessionRow(rig.frame(), "Priority").includes("Normal") && sessionRow(rig.frame(), "Spawn model").includes("rule: demos") &&
      switchRow(rig.frame()).includes("On · default"))

    owner.priority = "Low · this session"
    rowUpdate(rig, { metadata: { vibeterm: { priority: { value: "low" } } } })
    await rig.until("the saved priority", () => sessionRow(rig.frame(), "Priority").includes("Low · this session"))

    // Settings are in no row and no status, so nothing tells of a change: the end of the turn reads them, its steps do not.
    const before = reads.count
    owner.rule = "Off · rule: renamed"
    const turn = (type: "busy" | "idle") =>
      rig.emit({ id: `evt_turn_${type}`, type: "session.status", properties: { sessionID, status: { type } } })
    turn("busy")
    rowUpdate(rig, { metadata: { vibeterm: { priority: { value: "low" }, lastExecution: { at: 1 } } } })
    await rig.until("the turn to run", () => rig.api.state.session.status(sessionID)?.type === "busy")
    expect(reads.count).toBe(before)
    turn("idle")
    await rig.until("the changed setting", () => sessionRow(rig.frame(), "Spawn model").includes("rule: renamed"))
    expect(reads.count).toBe(before + 1)
  })
})

const automatic = {
  returnPreference: "inherit",
  returnEnabled: true,
  returnState: "preferred",
  next: opus,
} satisfies Partial<AutoSwitchStatus>

test("the auto-return toggle saves its own preference and keeps the draft", async () => {
  await withApp({ width: 120, autoSwitch: () => json(status(automatic)) }, async (rig) => {
    await rig.ready("second answer")
    rig.setDraft("still typing")
    await rig.press(CTRL_O)
    await rig.until("both rows", () =>
      switchRow(rig.frame()).includes("On · default") && returnRow(rig.frame()).includes("On · default"),
    )
    const saved = rig.gate(autoSwitchPath)
    await choose(rig, "Auto-return", "On · default", "Off")
    await rig.until("the save to reach the owner", () => rig.posts(autoSwitchPath, "PUT") === 1)
    expect(rig.bodies(autoSwitchPath, "PUT")).toEqual([
      { action: "set-return-preference", preference: "off", ownerEpoch: "epoch-1", revision: 3 },
    ])
    await rig.until("Saving on the auto-return row", () =>
      switchRow(rig.frame()).includes("On · default") && returnRow(rig.frame()).includes("On · Saving..."),
    )
    saved.resolve(
      json(status({ ...automatic, returnPreference: "off", returnEnabled: false, returnState: "return-off", revision: 4 })),
    )
    await rig.until("the owner's acknowledgement", () => /Off\s*$/.test(returnRow(rig.frame()).trimEnd()))
    await rig.press(ESC)
    expect(rig.draft().input).toBe("still typing")
  })
})

test("the next route is a preview: a submitted prompt still carries the composer's pick", async () => {
  const promptPath = `/session/${sessionID}/message`
  await withApp(
    { width: 120, turns: true, autoSwitch: () => json(status({ ...automatic, next: sol })) },
    async (rig) => {
      await rig.ready("second answer")
      await rig.until("the next route", () => rig.frame().includes("Next: sol xhigh (preferred: claude-opus-5-5 high)"))
      expect(metaRow(rig.frame())).toContain("Build · Model Test")
      rig.setDraft("go on")
      const sent = rig.gate(promptPath)
      await rig.press(ENTER)
      await rig.until("the prompt to reach the server", () => rig.posts(promptPath) === 1)
      sent.resolve(json({ info: { id: "msg_0099" }, parts: [] }))
      expect(rig.bodies(promptPath).at(-1)).toMatchObject({ agent: "build", model: { providerID: "test", modelID: "model" } })
    },
  )
})

test("the owner going idle rereads the status, which is where a ready return shows first", async () => {
  const server = { status: status({ ...automatic, effective: sol, returnState: "alternate", next: sol }) }
  await withApp({ width: 120, autoSwitch: () => json(server.status) }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the alternate", () => rig.frame().includes("Using sol xhigh (preferred: claude-opus-5-5 high)"))
    server.status = status({ ...automatic, effective: sol, returnState: "returning", next: opus, revision: 4 })
    rig.emit({ id: "evt_idle", type: "session.status", properties: { sessionID, status: { type: "idle" } } })
    await rig.until("the reread", () => rig.frame().includes("returning at next step"))
    expect(metaRow(rig.frame())).toContain("Build · Model Test")
  })
})

test.each([
  ["shortened", "Using Hephaestus sol xhigh (preferred: Build claude-opus-5-5 high)"],
  ["none", "Using sol xhigh (preferred: claude-opus-5-5 high)"],
] as const)("agent_display.notices %s decides the agents in the route line", async (name, route) => {
  const alternate = status({ reason: "alternate-active", effective: { ...sol, agent: "Hephaestus - Deep Agent" } })
  const config = { agent_display: { notices: { name } } }
  await withApp({ width: 120, autoSwitch: () => json(alternate), config }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the route line", () => rig.frame().includes(route))
  })
})

test("a session option the host saved is shown, and auto-switch is asked again: the host can change it without an event", async () => {
  const server = { status: status({ enabled: true }) }
  const option = (value: string, label: string) => ({
    sessionID,
    rows: [{
      key: "session.autoSwitchWhen", scope: "session" as const, label: "Auto-switch when", value, resolved: label, summary: label,
      source: { kind: "session", label: "this session" }, changed: false, editable: true,
      choices: [{ value: "low", label: "When low" }, { value: "never", label: "Not at all" }],
    }],
  })
  await withApp({ width: 100, autoSwitch: () => json(server.status) }, async (rig) => {
    await rig.ready("second answer")
    const written: unknown[] = []
    const host = { option: option("low", "When low") }
    rig.api.sessionOptions.register({
      read: async () => host.option,
      write: async (input) => {
        written.push(input)
        server.status = status({ enabled: false, revision: 4, preference: "off", reason: "session-off" })
        return (host.option = option("never", "Not at all"))
      },
    })
    await rig.press(CTRL_O)
    await rig.until("the host's row", () => rig.filterFocused() && sessionRow(rig.frame(), "Auto-switch when").includes("When low"))
    expect(switchRow(rig.frame())).toContain("On")
    await rig.click("Auto-switch when")
    await rig.until("its choices", () => rig.filterFocused() && rig.frame().includes("Not at all") && !rig.frame().includes("This session"))
    await rig.press("Not at all")
    await rig.press(ENTER)
    await rig.until("the write", () => written.length === 1)
    if (!rig.frame().includes("This session")) await rig.press(CTRL_O)
    await rig.until("the option and auto-switch as the host left them", () =>
      sessionRow(rig.frame(), "Auto-switch when").includes("Not at all") && switchRow(rig.frame()).includes("Off"))
  })
})
