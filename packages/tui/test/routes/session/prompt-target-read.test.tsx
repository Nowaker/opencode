import { expect, setDefaultTimeout, test } from "bun:test"
import { forkPath, revertPath, session, sessionID, withApp } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)
const abortPath = `/session/${sessionID}/abort`

test.each([
  { name: "missing cut while idle", cut: true, warning: /reverted message is missing/i },
  { name: "missing cut while running", cut: true, busy: true, warning: /reverted message is missing/i },
  { name: "live prompt before history while idle", live: true, warning: /history.*load|load.*history/i },
  { name: "live prompt before history while running", live: true, busy: true, warning: /history.*load|load.*history/i },
  { name: "background fork before history", live: true, fork: true, warning: /history.*load|load.*history/i },
  { name: "failed history read", live: true, fails: true, warning: /Retry loading the session history/i },
  { name: "loaded history with no prompts while running", answers: true, busy: true },
  { name: "loaded history with a prompt", target: "msg_0003" },
].flatMap((scenario) => [false, true].map((bound) => ({ ...scenario, bound }))))("prompt selection: $name (bounded=$bound)", async (scenario) => {
  const pending = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  const observed = { warned: false, confirm: false }
  const rig = await withApp({
    width: 110,
    config: { transcript: { bound_offscreen_history: scenario.bound } },
    history: (_url, rows) => {
      started.resolve()
      if (scenario.live) return pending.promise
      return json(scenario.answers ? rows.slice(-1) : rows)
    },
  }, async (rig) => {
    await started.promise
    if (scenario.live) {
      const id = "msg_live"
      rig.emit({ id: "evt_live", type: "message.updated", properties: { sessionID, info: {
        id, role: "user", sessionID, agent: "build", model: { providerID: "test", modelID: "model" }, time: { created: 1_700_000_000_099 },
      } } })
      rig.emit({ id: "evt_live_part", type: "message.part.updated", properties: { sessionID, part: {
        id: "prt_live", messageID: id, sessionID, type: "text", text: "live question",
      }, time: 1_700_000_000_099 } })
      await rig.until("the live prompt", () => rig.frame().includes("live question"))
      if (scenario.fails) {
        pending.resolve(json({ message: "history unavailable" }, { status: 500 }))
        await rig.until("the failed read notice", () => rig.frame().includes("history unavailable"))
      }
    } else {
      await rig.until("the loaded answer", () => rig.frame().includes("second answer") && rig.api.prompt.snapshot().focused)
    }
    if (scenario.cut) rig.updated({ messageID: "msg_missing" })
    const status = scenario.busy ? "busy" : "idle"
    rig.emit({ id: "evt_status", type: "session.status", properties: { sessionID, status: { type: status } } })
    await rig.until("the turn status and cut", () => rig.api.state.session.status(sessionID)?.type === status &&
      (!scenario.cut || rig.api.state.session.get(sessionID)?.revert?.messageID === "msg_missing"))
    const abort = rig.gate(abortPath)
    const revert = rig.gate(revertPath)
    const warning = () => scenario.warning?.test(rig.frame()) === true
    const confirmation = () => rig.frame().includes("Fork this session from the last prompt")
    if (scenario.fork) rig.api.keymap.dispatchCommand("session.fork.background.last-prompt")
    else await rig.press("\x18u")
    await rig.until("a warning or an attempted operation", () => warning() || confirmation() ||
      rig.posts(abortPath) + rig.posts(revertPath) > 0 || scenario.answers === true)
    observed.warned = warning()
    observed.confirm = confirmation()
    if (observed.confirm) rig.api.ui.dialog.clear()
    abort.resolve(json(true))
    revert.resolve(json(session))
    if (scenario.target) await rig.until("the target request", () => rig.posts(revertPath) === 1)
    pending.resolve(json([]))
  })
  expect({ ...observed, aborts: rig.posts(abortPath), forks: rig.posts(forkPath), reverts: rig.bodies(revertPath) }).toEqual({
    warned: scenario.warning !== undefined, confirm: false, aborts: 0, forks: 0,
    reverts: scenario.target ? [{ messageID: scenario.target, files: false }] : [],
  })
})
