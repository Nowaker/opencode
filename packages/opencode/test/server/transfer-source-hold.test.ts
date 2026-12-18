import { expect, test } from "bun:test"
import { MessageID } from "../../src/session/schema"
import { model, post, withHistoryServer } from "./message-history-fixture"

const MACHINE = "machine-source"
const hold = (sessionId: string, machineId: string) => JSON.stringify({
  sessionId, root: sessionId, jobId: "job_fixture", machineId, target: "mini", targetMachineId: "machine-target",
})

// A session open in an already-running OpenCode (the native session picker) is written through these same routes.
test.each([
  ["this machine", MACHINE, true],
  ["another machine", "machine-elsewhere", false],
] as const)("a transfer's source hold naming %s refuses history writes: %p", async (_case, holder, refused) => {
  await withHistoryServer(async (server) => {
    const sessionID = await server.createSession()
    const route = `/session/${sessionID}`
    const prompt = (text: string) => post({ messageID: MessageID.ascending(), model, noReply: true, parts: [{ type: "text", text }] })
    const first = await server.request(`${route}/message`, prompt("Human: before the move"))
    expect(first.status).toBe(200)
    const message = (await first.json() as { info: { id: string } }).info.id
    server.db.run(
      "UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.vibeterm.transferSourceHold', json(?)) WHERE id = ?",
      [hold(sessionID, holder), sessionID])
    const row = () => server.db.query("SELECT revert, metadata, time_updated FROM session WHERE id = ?").get(sessionID)
    const messages = () => server.db.query("SELECT id FROM message WHERE session_id = ? ORDER BY id").all(sessionID)
    const before = { row: row(), messages: messages() }

    const attempts = [
      ["revert", "/revert", post({ messageID: message })],
      ["prompt", "/message", prompt("Human: during the move")],
      ["delete", `/message/${message}`, { method: "DELETE" }],
    ] as const
    for (const [label, suffix, init] of attempts) {
      const response = await server.request(`${route}${suffix}`, init)
      if (!refused) {
        expect(response.status, label).toBeLessThan(400)
        continue
      }
      expect(response.status, label).toBe(409)
      expect(await response.json(), label).toEqual({ name: "ProtectedMessageHistoryError", data: {
        code: "protected-message-history",
        message: "This session is being moved to mini (transfer job_fixture); it cannot change here unless that move rolls back. " +
          `To finish or roll back the move, run on mini: vt-transfer-session session=${sessionID}`,
      } })
    }
    if (refused) {
      expect({ row: row(), messages: messages() }).toEqual(before)
      server.db.run("UPDATE session SET metadata = json_remove(metadata, '$.vibeterm.transferSourceHold') WHERE id = ?", [sessionID])
      expect((await server.request(`${route}/revert`, post({ messageID: message }))).status).toBe(200)
    }
  }, { env: { VIBETERM_MACHINE_ID: MACHINE } })
}, 120_000)
