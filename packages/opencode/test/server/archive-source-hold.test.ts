import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import type { ShellJobRecord } from "../../src/tool/shell/job-record"
import { post, withHistoryServer } from "./message-history-fixture"

const machineId = "machine-source"

test("archive PATCH refuses a racing source hold before changing any field or stopping a kept command", async () => {
  await withHistoryServer(async (server) => {
    const sessionId = await server.createSession()
    // Seed the on-disk contract for a kept command from an earlier engine. Its stop handle is harmless.
    const jobDir = path.join(path.dirname(server.snapshots), "shell-jobs", "archive-fixture")
    const jobFile = Bun.file(path.join(jobDir, "job.json"))
    await mkdir(jobDir, { recursive: true })
    const job = {
      version: 2,
      id: "archive-fixture",
      sessionID: sessionId,
      messageID: "msg_archive_fixture",
      callID: "call_archive_fixture",
      command: "fixture command",
      directory: server.project,
      state: "background",
      startedAt: Date.now(),
      timeoutMs: null,
      outputPath: path.join(jobDir, "output"),
      notify: [],
      lines: { sequence: 0, bytes: 0 },
      machine: machineId,
      owner: null,
    } satisfies ShellJobRecord.Info
    await Bun.write(jobFile, JSON.stringify(job))
    await Bun.write(path.join(jobDir, "handle.json"), JSON.stringify({
      version: 2, ready: true, attach: ["/bin/true"], stop: ["/bin/true"],
    }))

    const row = server.db.query("SELECT * FROM session WHERE id = ?")
    server.db.run("BEGIN IMMEDIATE")
    const patch = server.request(`/session/${sessionId}`, {
      ...post({ title: "Must not change", time: { archived: Date.now() } }),
      method: "PATCH",
    })
    try {
      const waited = async () => {
        const deadline = performance.now() + 5_000
        do {
          const busy = await server.request("/global/busy")
          const { open } = z.object({ open: z.array(z.object({ name: z.string() })) }).parse(await busy.json())
          if (open.some((span) => span.name === "sqlite.wait")) return
          await Bun.sleep(10)
        } while (performance.now() < deadline)
        throw new Error("Archive PATCH did not wait for the SQLite writer")
      }
      await Promise.race([
        waited(),
        patch.then(({ status }) => { throw new Error(`Archive PATCH completed before the hold committed (${status})`) }),
      ])
      server.db.run(
        "UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.vibeterm.transferSourceHold', json(?)) WHERE id = ?",
        [JSON.stringify({ sessionId, root: sessionId, jobId: "job_fixture", machineId, target: "mini", targetMachineId: "machine-target" }), sessionId],
      )
      const before = row.get(sessionId)
      server.db.run("COMMIT")

      const response = await patch
      expect({ status: response.status, row: row.get(sessionId), job: await jobFile.json() }).toEqual({
        status: 409, row: before, job,
      })
    } finally {
      if (server.db.inTransaction) server.db.run("ROLLBACK")
      await patch
    }
  }, { env: { VIBETERM_MACHINE_ID: machineId } })
}, 120_000)
