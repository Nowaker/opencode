import { expect, spyOn, test } from "bun:test"
import { applyPath, revertPath, session, sessionID, withApp } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

test.each(["session.undo.messages", "session.revert.apply"] as const)("an unanswered undo drops queued undo and reports %s during recovery", async (duringRecovery) => {
  const reread = Promise.withResolvers<void>()
  let hold = false
  await withApp({ width: 110, history: async (_url, messages) => {
    if (hold) await reread.promise
    return json(messages)
  } }, async (rig) => {
    await rig.ready("second answer")
    const request = rig.gate(revertPath)
    const set = globalThis.setTimeout
    const waits: (() => void)[] = []
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(new Proxy(set, {
      apply(target, receiver, [callback, delay, ...args]: unknown[]) {
        if (delay === 120_000 && typeof callback === "function") waits.push(() => callback(...args))
        return Reflect.apply(target, receiver, [callback, delay, ...args])
      },
    }))
    try {
      rig.api.keymap.dispatchCommand("session.undo.messages")
      await rig.until("the first undo", () => rig.posts(revertPath) === 1)
      expect(rig.api.state.session.get(sessionID)?.revert?.messageID).toBe("msg_0003")
      rig.api.keymap.dispatchCommand("session.undo.messages")
      const expire = waits.at(-1)
      expect(expire).toBeDefined()
      hold = true
      expire?.()
      await rig.until("the timeout notice while the engine reread is held", () =>
        ["result is unknown", "queued steps dropped", "Rereading"].every((text) => rig.frame().includes(text)),
      )
      rig.api.keymap.dispatchCommand(duringRecovery)
      await rig.until("feedback on a fresh press during the reread", () => /still reading/i.test(rig.frame()))
      expect([rig.posts(revertPath), rig.posts(applyPath)]).toEqual([1, 0])
      reread.resolve()
      await rig.until("the engine reread restored the visible history", () => !rig.api.state.session.get(sessionID)?.revert)
      request.resolve(json({ ...session, revert: { messageID: "msg_0003" } }))
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(rig.posts(revertPath)).toBe(1)
      expect(rig.api.state.session.get(sessionID)?.revert).toBeUndefined()
    } finally {
      timer.mockRestore()
      request.resolve(json(session))
      reread.resolve()
    }
  })
})
