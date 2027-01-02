import { expect, test } from "bun:test"
import { tmpdir } from "../../../fixture/fixture"
import { directory, json, mount } from "./sync-fixture"
import type { Session } from "@opencode-ai/sdk/v2"

for (const bounded of [true, false]) {
  for (const confirmation of ["new cut", "clear", "exact optimistic cut", "tie", "newer read"] as const) {
    test(`forced history preserves engine confirmation: ${confirmation}, bounded=${bounded}`, async () => {
      await using tmp = await tmpdir()
      await Bun.write(`${tmp.path}/kv.json`, "{}")
      const sessionID = "ses_confirmed_cut"
      const path = `/session/${sessionID}`
      const stored = { id: sessionID, slug: "cut", directory, projectID: "proj_test", version: "1", title: "Cut", time: { created: 1, updated: 3 }, revert: { messageID: "msg_2" } } satisfies Session
      const answer = {
        ...stored,
        title: "Session from read",
        time: { created: 1, updated: confirmation === "newer read" ? 4 : confirmation === "tie" ? 3 : 2 },
        revert: confirmation === "clear" || confirmation === "newer read"
          ? { messageID: "msg_1", snapshot: "read snapshot" }
          : undefined,
      }
      const updated = confirmation === "exact optimistic cut" ? stored : {
        ...stored,
        title: "Session from event",
        revert: confirmation === "clear" ? undefined : { messageID: "msg_3", snapshot: "event snapshot" },
      }
      const sessionDelivered = Promise.withResolvers<void>()
      const messagesRequested = Promise.withResolvers<void>()
      const messages = Promise.withResolvers<Response>()
      let recovering = false
      const { app, sync, emit, delivered } = await mount((url) => {
        if (url.pathname === "/session/status") return json({})
        if (url.pathname === path) {
          if (!recovering) return json(stored)
          return new Response(new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(new TextEncoder().encode(JSON.stringify(answer)))
              controller.close()
              sessionDelivered.resolve()
            },
          }, { highWaterMark: 0 }), { headers: { "content-type": "application/json" } })
        }
        if (url.pathname === `${path}/todo` || url.pathname === `${path}/diff`) return json([])
        if (url.pathname !== `${path}/message`) return
        if (!recovering) return json([])
        messagesRequested.resolve()
        return messages.promise
      }, tmp.path, { transcript: { bound_offscreen_history: bounded } })
      const leave = sync.session.hold(sessionID)
      try {
        await sync.session.sync(sessionID)
        recovering = true
        const read = sync.session.sync(sessionID, { force: true, wait: (request) => request })
        await Promise.all([sessionDelivered.promise, messagesRequested.promise])
        await delivered(() => {
          const id = "evt_confirmed_cut"
          emit({ directory, project: "proj_test", payload: { id, type: "session.updated", properties: { sessionID, info: updated } } })
          return id
        })
        expect(sync.session.get(sessionID)).toEqual(updated)
        messages.resolve(json([]))
        await read
        expect(sync.session.get(sessionID)).toEqual(confirmation === "newer read" ? answer : updated)
      } finally {
        messages.resolve(json([]))
        leave()
        app.renderer.destroy()
      }
    })
  }
}

for (const bounded of [true, false]) {
  for (const event of ["reconnect", "disposal then reconnect", "disposed", "failure", "replacement", "forced", "move", "forced move"] as const) {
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
      const forced = event === "forced" || event === "forced move"
      try {
        const read = sync.session.sync(sessionID, forced ? forcedOptions : event === "replacement" ? {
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
          if (event === "disposal then reconnect") await delivered(() => {
            emit({ directory, project: "proj_test", payload: { id: "evt_disposed_first", type: "server.instance.disposed", properties: { directory } } })
            return "evt_disposed_first"
          })
          if (event === "disposed") await delivered(() => {
            emit({ directory, project: "proj_test", payload: { id: "evt_connected", type: "server.connected", properties: {} } })
            return "evt_connected"
          })
          await delivered(() => {
            const source = { directory, project: "proj_test" }
            if (event === "move" || event === "forced move") {
              emit({ ...source, payload: { id: "evt_move", type: "session.next.moved", properties: { sessionID, timestamp: 9, location: { directory }, subdirectory: "moved" } } })
              return "evt_move"
            }
            if (event === "disposed") {
              for (const id of ["evt_disposed_1", "evt_disposed_2"])
                emit({ ...source, payload: { id, type: "server.instance.disposed", properties: { directory } } })
              return "evt_disposed_2"
            }
            for (const id of ["evt_connected", "evt_reconnected"])
              emit({ ...source, payload: { id, type: "server.connected", properties: {} } })
            return "evt_reconnected"
          })
          if (forced) {
            if (event === "forced") await replacementStarted.promise
            answer.resolve(json([rows[0]]))
            await expect(read).rejects.toThrow("Session changed during revert recovery")
            expect(reads).toBe(event === "forced move" ? 1 : 2)
            return
          }
          if (event === "disposed") {
            await delivered(() => {
              emit({ directory, project: "proj_test", payload: { id: "evt_disposed_later", type: "server.instance.disposed", properties: { directory } } })
              return "evt_disposed_later"
            })
            expect(reads).toBe(1)
          }
          if (event === "reconnect" || event === "disposal then reconnect") {
            await replacementStarted.promise
            await sync.session.sync(sessionID)
            expect(sync.data.message[sessionID]).toEqual([rows[1]?.info])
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

for (const bounded of [true, false]) {
  for (const widen of [true, false]) test(`forced recovery applies the engine cut, bounded=${bounded}, widen=${widen}`, async () => {
    await using tmp = await tmpdir()
    await Bun.write(`${tmp.path}/kv.json`, "{}")
    const sessionID = "ses_recovery_width"
    const path = `/session/${sessionID}`
    const rows = [1, 2, 3, 4].map((created) => ({ info: { id: `msg_${created}`, sessionID, role: "user" as const, agent: "build", model: { providerID: "test", modelID: "test" }, time: { created } }, parts: [] }))
    const stored = { id: sessionID, directory, slug: "width", title: "Width", projectID: "proj_test", version: "1", time: { created: 1, updated: 1 } }
    const started = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<Response>()
    const page = (limit: number) => json(rows.slice(-limit), { headers: { "x-total-count": "4" } })
    let reads = 0
    const { app, sync } = await mount((url) => {
      if (url.pathname === "/session/status") return json({})
      if (url.pathname === path) return json(stored)
      if (url.pathname === `${path}/todo` || url.pathname === `${path}/diff`) return json([])
      if (url.pathname !== `${path}/message`) return
      if (++reads === 2) {
        started.resolve()
        return answer.promise
      }
      return page(Number(url.searchParams.get("limit")))
    }, tmp.path, { transcript: { bound_offscreen_history: bounded, max_messages: 3, keep_first_prompt: false } })
    const leave = sync.session.hold(sessionID)
    try {
      await sync.session.sync(sessionID)
      const recovering = sync.session.sync(sessionID, { force: true, wait: (request) => request })
      await started.promise
      sync.set("session", (session) => session.id === sessionID, "revert", { messageID: "msg_3" })
      if (widen) await sync.session.load(sessionID, "all")
      answer.resolve(page(3))
      await recovering
      expect(sync.data.message[sessionID]).toEqual((widen ? rows : rows.slice(-3)).map((row) => row.info))
      expect(sync.session.get(sessionID)?.revert).toBeUndefined()
      expect(reads).toBe(widen ? 4 : 2)
    } finally {
      answer.resolve(page(3))
      leave()
      app.renderer.destroy()
    }
  })
}
