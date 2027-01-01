import { expect, test } from "bun:test"
import { tmpdir } from "../../../fixture/fixture"
import { directory, json, mount } from "./sync-fixture"

for (const bounded of [true, false]) {
  for (const event of ["reconnect", "disposed", "failure", "replacement", "forced"] as const) {
    test(`first history read: ${event}, bounded=${bounded}`, async () => {
      await using tmp = await tmpdir()
      await Bun.write(`${tmp.path}/kv.json`, "{}")
      const sessionID = "ses_interrupted"
      const path = `/session/${sessionID}`
      const rows = [1, 2].map((created) => ({
        info: { id: `msg_${created}`, sessionID, role: "user" as const, agent: "build", model: { providerID: "test", modelID: "test" }, time: { created } },
        parts: [],
      }))
      const started = Promise.withResolvers<void>()
      const answer = Promise.withResolvers<Response>()
      const replacementStarted = Promise.withResolvers<void>()
      const replacement = Promise.withResolvers<Response>()
      const joined = Promise.withResolvers<void>()
      let waiting = false
      let reads = 0
      const { app, sync, delivered, emit } = await mount((url) => {
        if (url.pathname === "/session/status") return json({})
        if (url.pathname === path) {
          if (event === "failure" && reads === 0) return answer.promise
          return json({ id: sessionID, directory, title: "Interrupted", time: { created: 1, updated: 1 } })
        }
        if (url.pathname === `${path}/todo` || url.pathname === `${path}/diff`) return json([])
        if (url.pathname !== `${path}/message`) return
        if (++reads === 1) {
          started.resolve()
          return event === "failure" ? json([rows[0]]) : answer.promise
        }
        replacementStarted.resolve()
        return event === "replacement" ? replacement.promise : json([rows[1]])
      }, tmp.path, { transcript: { bound_offscreen_history: bounded, max_messages: 3 } })
      const forcedOptions = { force: true, wait: <T,>(request: Promise<T>) => request }
      try {
        const read = sync.session.sync(sessionID, event === "forced" ? forcedOptions : event === "replacement" ? {
          wait<T>(request: Promise<T>) {
            if (waiting) joined.resolve()
            waiting = true
            return request
          },
        } : undefined)
        await started.promise
        if (event === "replacement") {
          const newer = sync.session.sync(sessionID, forcedOptions)
          await replacementStarted.promise
          answer.resolve(json([rows[0]]))
          await Promise.race([joined.promise, read])
          expect(sync.data.message[sessionID]).toBeUndefined()
          replacement.resolve(json([rows[1]]))
          await read
          expect(sync.data.message[sessionID]).toEqual([rows[1]?.info])
          await newer
        } else {
          await delivered(() => {
            const source = { directory, project: "proj_test" }
            if (event === "disposed") {
              emit({ ...source, payload: { id: "evt_disposed", type: "server.instance.disposed", properties: { directory } } })
              return "evt_disposed"
            }
            for (const id of ["evt_connected", "evt_reconnected"])
              emit({ ...source, payload: { id, type: "server.connected", properties: {} } })
            return "evt_reconnected"
          })
          if (event === "forced") {
            answer.resolve(json([rows[0]]))
            await expect(read).rejects.toThrow("Session changed during revert recovery")
            // Bounded mode independently refreshes held history after reconnect.
            expect(reads).toBe(bounded ? 2 : 1)
            return
          }
          answer.resolve(event === "failure" ? json({ data: { message: "old connection failed" } }, { status: 400 }) : json([rows[0]]))
          await read
          expect(sync.data.message[sessionID]).toEqual([rows[1]?.info])
          expect(sync.data.history_error[sessionID]).toBeUndefined()
        }
        expect(reads).toBe(2)
      } finally {
        answer.resolve(json([rows[0]]))
        replacement.resolve(json([rows[1]]))
        app.renderer.destroy()
      }
    })
  }
}
