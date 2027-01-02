import { expect, test } from "bun:test"
import { tmpdir } from "../../../fixture/fixture"
import { directory, json, mount } from "./sync-fixture"

const sessionID = "ses_held"
const path = `/session/${sessionID}`
const info = { id: "msg_recovered", sessionID, role: "user" as const, agent: "build", model: { providerID: "test", modelID: "test" }, time: { created: 1 } }
const config = { transcript: { bound_offscreen_history: true } }

for (const event of ["server.connected", "server.instance.disposed"] as const) {
  for (const failed of [true, false]) test(`held history refreshes on ${event}, previous failure=${failed}`, async () => {
    await using tmp = await tmpdir()
    await Bun.write(`${tmp.path}/kv.json`, "{}")
    const requested = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    let recover = !failed
    const { app, sync, delivered, emit } = await mount((url) => {
      if (url.pathname === "/session/status") return json({})
      if (url.pathname === path) return json({ id: sessionID, directory })
      if (url.pathname === `${path}/todo` || url.pathname === `${path}/diff`) return json([])
      if (url.pathname !== `${path}/message`) return
      if (!recover) return json({ data: { message: "down" } }, { status: 500 })
      requested.resolve()
      return response.promise
    }, tmp.path, config)
    const leave = sync.session.hold(sessionID)
    const release = () => response.resolve(json([{ info, parts: [] }]))
    try {
      if (failed) {
        await sync.session.sync(sessionID)
        expect(sync.data.history_error[sessionID]).toBeDefined()
        recover = true
      }
      await delivered(() => {
        emit({ directory, project: "proj_test", payload: { id: "evt_connect", type: "server.connected", properties: {} } })
        const payload = event === "server.connected"
          ? { id: "evt_refresh", type: event, properties: {} } as const
          : { id: "evt_refresh", type: event, properties: { directory } } as const
        emit({ directory, project: "proj_test", payload })
        return payload.id
      })
      const deadline = setTimeout(() => requested.reject(new Error("held history did not refresh")), 1000)
      try { await requested.promise } finally { clearTimeout(deadline) }
      const read = sync.session.sync(sessionID)
      release()
      await read
      expect(sync.data.message[sessionID]).toEqual([info])
      expect(sync.data.history_error[sessionID]).toBeUndefined()
    } finally {
      release()
      leave()
      app.renderer.destroy()
    }
  })
}
