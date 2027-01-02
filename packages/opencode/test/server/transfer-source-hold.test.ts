import { expect, test } from "bun:test"
import { z } from "zod"
import type { Database } from "bun:sqlite"
import { MessageID } from "../../src/session/schema"
import { model, post, withHistoryServer } from "./message-history-fixture"

const machineId = "machine-source"

function installSourceHold(db: Database, sessionId: string, fields: { readonly machineId?: string; readonly jobId?: string } = {}) {
  db.run(
    "UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.vibeterm.transferSourceHold', json(?)) WHERE id = ?",
    [JSON.stringify({ sessionId, root: sessionId, jobId: "job_fixture", machineId, target: "mini", targetMachineId: "machine-target", ...fields }), sessionId],
  )
}

test.each([
  ["this machine", machineId, true],
  ["another machine", "machine-elsewhere", false],
] as const)("history writes under a transfer hold naming %s", async (_case, holder, refused) => {
  await withHistoryServer(async (server) => {
    const sessionId = await server.createSession()
    const route = `/session/${sessionId}`
    const prompt = (text: string) =>
      post({ messageID: MessageID.ascending(), model, noReply: true, parts: [{ type: "text", text }] })
    const first = await server.request(`${route}/message`, prompt("Human: before the move"))
    expect(first.status).toBe(200)
    const messageId = z.object({ info: z.object({ id: z.string() }) }).parse(await first.json()).info.id
    const pausedId = await server.createSession()
    const pausedRoute = `/session/${pausedId}`
    expect((await server.request(`${pausedRoute}/pause`, { method: "POST" })).status).toBe(200)

    for (const id of [sessionId, pausedId]) {
      installSourceHold(server.db, id, { machineId: holder })
    }
    const snapshot = () => ({
      sessions: server.db.query("SELECT id, revert, metadata, time_updated FROM session WHERE id IN (?, ?) ORDER BY id").all(sessionId, pausedId),
      messages: server.db.query("SELECT id FROM message WHERE session_id IN (?, ?) ORDER BY id").all(sessionId, pausedId),
    })
    const before = snapshot()
    const read = await server.request(route)
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ id: sessionId })

    const attempts = [
      [sessionId, "prompt", `${route}/message`, prompt("Human: during the move")],
      [sessionId, "revert", `${route}/revert`, post({ messageID: messageId, files: false })],
      [sessionId, "delete", `${route}/message/${messageId}`, { method: "DELETE" }],
      [sessionId, "pause", `${route}/pause`, { method: "POST" }],
      [pausedId, "discard", `${pausedRoute}/discard`, { method: "POST" }],
      [pausedId, "unpause", `${pausedRoute}/unpause`, { method: "POST" }],
    ] as const
    for (const [id, label, url, init] of attempts) {
      const response = await server.request(url, init)
      if (!refused) {
        expect(response.status, label).toBe(200)
        continue
      }
      expect(response.status, label).toBe(409)
      expect(await response.json(), label).toEqual({ name: "ProtectedMessageHistoryError", data: {
        code: "protected-message-history",
        message: "This session is being moved to mini (transfer job_fixture); it cannot change here unless that move rolls back. " +
          `To finish or roll back the move, run on mini: vt-transfer-session session=${id}; ` +
          `if mini cannot be reached, here: vt-transfer-session session=${id} keep_here=true (the session stays here)`,
      } })
      expect(snapshot(), label).toEqual(before)
    }
    if (refused) {
      server.db.run("UPDATE session SET metadata = json_remove(metadata, '$.vibeterm.transferSourceHold') WHERE id IN (?, ?)", [sessionId, pausedId])
      expect((await server.request(`${route}/revert`, post({ messageID: messageId, files: false }))).status).toBe(200)
      expect((await server.request(`${pausedRoute}/unpause`, { method: "POST" })).status).toBe(200)
    }
  }, { env: { VIBETERM_MACHINE_ID: machineId } })
}, 120_000)

test("HTTP message deletion refuses a source hold committed while waiting for SQLite", async () => {
  await withHistoryServer(async (server) => {
    const sessionId = await server.createSession()
    const messageId = MessageID.ascending()
    const route = `/session/${sessionId}/message/${messageId}`
    const prompt = await server.request(`/session/${sessionId}/message`, post({
      messageID: messageId, model, noReply: true, parts: [{ type: "text", text: "Human: keep this message" }],
    }))
    expect(prompt.status).toBe(200)

    server.db.run("BEGIN IMMEDIATE")
    const deletion = server.request(route, { method: "DELETE" })
    try {
      // The server reports this only after its BEGIN IMMEDIATE finds our writer lock.
      const waited = async () => {
        const deadline = performance.now() + 5_000
        do {
          const busy = await server.request("/global/busy")
          const { open } = z.object({ open: z.array(z.object({ name: z.string() })) }).parse(await busy.json())
          if (open.some((span) => span.name === "sqlite.wait")) return
          await Bun.sleep(10)
        } while (performance.now() < deadline)
        throw new Error("HTTP delete did not wait for the SQLite writer")
      }
      await Promise.race([
        waited(),
        deletion.then(({ status }) => { throw new Error(`HTTP delete completed before the hold committed (${status})`) }),
      ])
      installSourceHold(server.db, sessionId)
      server.db.run("COMMIT")
      const response = await deletion
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ name: "ProtectedMessageHistoryError" })
      expect((await server.request(route)).status).toBe(200)
    } finally {
      if (server.db.inTransaction) server.db.run("ROLLBACK")
      await deletion
    }
  }, { env: { VIBETERM_MACHINE_ID: machineId } })
}, 120_000)

test("a previously issued plugin history revision cannot mutate a held session", async () => {
  await withHistoryServer(async (server) => {
    const sessionId = await server.createSession()
    const route = `/session/${sessionId}`
    const messageId = MessageID.ascending()
    const prompt = await server.request(`${route}/message`, post({
      messageID: messageId, model, noReply: true, parts: [{ type: "text", text: "Human: undo candidate" }],
    }))
    expect(prompt.status).toBe(200)
    const ready = z.object({ status: z.literal("ready"), revision: z.string().min(1), canUndo: z.literal(true) })
      .parse(await server.history(sessionId, { operation: "read" }))
    installSourceHold(server.db, sessionId)
    const row = server.db.query("SELECT metadata, revert, time_updated FROM session WHERE id = ?")
    const before = row.get(sessionId)

    expect(await server.history(sessionId, {
      operation: "mutate", mutation: { action: "undo", expectedRevision: ready.revision },
    })).toEqual({ version: 1, status: "rejected", reason: "paused" })
    expect(row.get(sessionId)).toEqual(before)
    const read = await server.request(route)
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ id: sessionId })
  }, { env: { VIBETERM_MACHINE_ID: machineId } })
}, 120_000)

test("a source hold with an empty job ID does not bind to the local session", async () => {
  await withHistoryServer(async (server) => {
    const sessionId = await server.createSession()
    installSourceHold(server.db, sessionId, { jobId: "" })
    const messageId = MessageID.ascending()
    const response = await server.request(`/session/${sessionId}/message`, post({
      messageID: messageId, model, noReply: true, parts: [{ type: "text", text: "Human: malformed hold ignored" }],
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ info: { id: messageId } })
  }, { env: { VIBETERM_MACHINE_ID: machineId } })
}, 120_000)
