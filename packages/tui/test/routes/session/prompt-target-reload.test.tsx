import { expect, setDefaultTimeout, test } from "bun:test"
import { revertPath, session, sessionID, withApp } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)
const abortPath = `/session/${sessionID}/abort`

test.each([
  { move: "session.updated", busy: false, fork: false, fail: false },
  { move: "session.next.moved", busy: true, fork: false, fail: false },
  { move: "session.updated", busy: false, fork: true, fail: false },
  { move: "session.next.moved", busy: false, fork: false, fail: true },
] as const)("reloads bounded history after $move (busy=$busy fork=$fork fail=$fail)", async (scenario) => {
  const reread = Promise.withResolvers<void>()
  let reload = false
  let reads = 0
  const result = { refused: false, loaded: false, retried: false, effectBeforeRepeat: 0 }
  const rig = await withApp({
    width: 110,
    config: { transcript: { bound_offscreen_history: true } },
    history: async (_url, rows) => {
      reads++
      if (reload) await reread.promise
      if (!reload) return json(rows)
      if (scenario.fail) return json({ message: "history unavailable" }, { status: 500 })
      return json([...rows.slice(0, -1), {
        info: rows[3].info,
        parts: [{ ...rows[3].parts[0], text: "reread answer" }],
      }])
    },
  }, async (rig) => {
    await rig.ready("second answer")
    const before = reads
    reload = true
    const directory = "/elsewhere"
    if (scenario.move === "session.updated") {
      rig.emit({ id: "evt_move", type: "session.updated", properties: { sessionID, info: { ...session, directory } } })
    } else {
      rig.emit({ id: "evt_move", type: "session.next.moved", properties: { sessionID, timestamp: Date.now(), location: { directory } } })
    }
    await rig.until("the moved session", () => rig.api.state.session.get(sessionID)?.directory === directory)
    const status = scenario.busy ? "busy" : "idle"
    rig.emit({ id: "evt_status", type: "session.status", properties: { sessionID, status: { type: status } } })
    await rig.until("turn status", () => rig.api.state.session.status(sessionID)?.type === status)
    const command = scenario.fork ? "session.fork.background.last-prompt" : "session.undo"
    const reverting = rig.gate(revertPath)
    const confirm = () => rig.frame().includes("Fork this session from the last prompt")
    rig.api.keymap.dispatchCommand(command)
    await rig.until("the refused first press", () => /history to load/i.test(rig.frame()) || reads > before || confirm())
    result.refused = !confirm()
    result.loaded = reads > before
    reread.resolve()
    if (!result.loaded) return
    if (scenario.fail) {
      await rig.until("the reload error", () => rig.frame().includes("history unavailable"))
      rig.api.keymap.dispatchCommand(command)
      await rig.until("the retry command warning", () => rig.frame().includes("Retry loading the session history"))
      result.retried = true
      return
    }
    await rig.until("the reread restores the transcript", () => rig.frame().includes("reread answer"))
    result.effectBeforeRepeat = rig.posts(abortPath) + rig.posts(revertPath) + Number(confirm())
    rig.emit({ id: "evt_idle", type: "session.status", properties: { sessionID, status: { type: "idle" } } })
    await rig.until("idle before repeating", () => rig.api.state.session.status(sessionID)?.type === "idle")
    rig.api.keymap.dispatchCommand(command)
    await rig.until("the explicitly repeated action", () => confirm() || rig.posts(revertPath) === 1)
    result.retried = scenario.fork ? confirm() : rig.bodies(revertPath).at(-1)?.messageID === "msg_0003"
    if (confirm()) rig.api.ui.dialog.clear()
    reverting.resolve(json(session))
  })
  expect({ ...result, aborts: rig.posts(abortPath) }).toEqual({
    refused: true, loaded: true, retried: true, effectBeforeRepeat: 0, aborts: 0,
  })
})

test("undo joins the reconnect read without aborting and reports its failure", async () => {
  const response = Promise.withResolvers<Response>()
  let reconnecting = false
  let reads = 0
  const rig = await withApp({
    width: 110,
    config: { transcript: { bound_offscreen_history: true } },
    history: (_url, rows) => {
      if (!reconnecting) return json(rows)
      reads++
      return reads === 1 ? response.promise : json([...rows.slice(0, -1), {
        info: rows[3].info,
        parts: [{ ...rows[3].parts[0], text: "recovered answer" }],
      }])
    },
  }, async (rig) => {
    await rig.ready("second answer")
    reconnecting = true
    rig.emit({ id: "evt_connected", type: "server.connected", properties: {} })
    rig.emit({ id: "evt_reconnected", type: "server.connected", properties: {} })
    await rig.until("the reconnect read", () => reads > 0)
    rig.api.keymap.dispatchCommand("session.undo")
    await rig.until("the refused undo", () => /history to load/i.test(rig.frame()))
    response.resolve(json({ message: "reconnect history unavailable" }, { status: 500 }))
    await rig.until("the reported reconnect failure", () => rig.frame().includes("reconnect history unavailable"))
    rig.api.keymap.dispatchCommand("session.undo")
    await rig.until("the next press reloads the history", () => rig.frame().includes("recovered answer"))
    expect(rig.posts(abortPath) + rig.posts(revertPath)).toBe(0)
    rig.emit({ id: "evt_idle", type: "session.status", properties: { sessionID, status: { type: "idle" } } })
    await rig.until("idle before repeating", () => rig.api.state.session.status(sessionID)?.type === "idle")
    const reverted = rig.gate(revertPath)
    rig.api.keymap.dispatchCommand("session.undo")
    await rig.until("explicit undo after recovery", () => rig.posts(revertPath) === 1)
    expect(rig.bodies(revertPath).at(-1)?.messageID).toBe("msg_0003")
    reverted.resolve(json(session))
  })
  expect({ reads, aborts: rig.posts(abortPath), reverts: rig.posts(revertPath) }).toEqual({ reads: 2, aborts: 0, reverts: 1 })
})
