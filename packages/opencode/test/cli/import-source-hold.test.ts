import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"

test("CLI import cannot relocate or append to a held session, but succeeds after release", async () => {
  await using source = await tmpdir()
  await using destination = await tmpdir()
  const entry = path.resolve(import.meta.dir, "../../src/index.ts")
  const database = path.join(source.path, "import.db")
  const seed = path.join(source.path, "seed.json")
  const archive = path.join(source.path, "archive.json")
  const sessionID = "ses_import_fixture"
  const messageID = "msg_import_fixture"
  const partID = "prt_import_fixture"
  const machineId = "machine-source"
  const info = { id: sessionID, slug: "import-fixture", title: "Import fixture", version: "1", time: { created: 1, updated: 1 } }
  await Bun.write(seed, JSON.stringify({ info, messages: [] }))
  await Bun.write(archive, JSON.stringify({
    info,
    messages: [{
      info: { id: messageID, sessionID, role: "user", time: { created: 2 }, agent: "build", model: { providerID: "test", modelID: "test-model" } },
      parts: [{ id: partID, sessionID, messageID, type: "text", text: "Imported text" }],
    }],
  }))

  const importFile = (cwd: string, file: string) => Bun.spawnSync(
    [process.execPath, "--no-env-file", "run", entry, "import", file],
    {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
      env: {
        HOME: source.path,
        OPENCODE_TEST_HOME: source.path,
        XDG_CONFIG_HOME: path.join(source.path, "config"),
        XDG_DATA_HOME: path.join(source.path, "data"),
        XDG_STATE_HOME: path.join(source.path, "state"),
        XDG_CACHE_HOME: path.join(source.path, "cache"),
        OPENCODE_DB: database,
        OPENCODE_PURE: "1",
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        VIBETERM_MACHINE_ID: machineId,
      },
    },
  )
  const seeded = importFile(source.path, seed)
  expect(seeded.exitCode, seeded.stderr.toString()).toBe(0)

  using db = new Database(database, { create: false })
  const hold = { sessionId: sessionID, root: sessionID, jobId: "job_fixture", machineId, target: "mini", targetMachineId: "machine-target" }
  expect(db.run("UPDATE session SET metadata = ? WHERE id = ?", [JSON.stringify({ vibeterm: { transferSourceHold: hold } }), sessionID]).changes).toBe(1)
  const snapshot = () => ({
    session: db.query("SELECT * FROM session WHERE id = ?").get(sessionID),
    messages: db.query("SELECT id FROM message WHERE session_id = ? ORDER BY id").all(sessionID),
    parts: db.query("SELECT id, message_id FROM part WHERE session_id = ? ORDER BY id").all(sessionID),
  })
  const before = snapshot()

  const held = importFile(destination.path, archive)
  expect(snapshot()).toEqual(before)
  expect(held.exitCode).not.toBe(0)

  db.run("UPDATE session SET metadata = json_remove(metadata, '$.vibeterm.transferSourceHold') WHERE id = ?", [sessionID])
  const released = importFile(destination.path, archive)
  expect(released.exitCode, released.stderr.toString()).toBe(0)
  expect(snapshot()).toMatchObject({
    session: { directory: destination.path },
    messages: [{ id: messageID }],
    parts: [{ id: partID, message_id: messageID }],
  })

  const foreignID = "ses_import_foreign"
  const newPartID = "prt_import_foreign"
  const foreignArchive = (id: string) => JSON.stringify({
    info: { ...info, id: foreignID },
    messages: [{
      info: { id: messageID, sessionID: foreignID, role: "user", time: { created: 2 }, agent: "build", model: { providerID: "test", modelID: "test-model" } },
      parts: [{ id, sessionID: foreignID, messageID, type: "text", text: "Foreign import" }],
    }],
  })
  db.run("UPDATE session SET metadata = ? WHERE id = ?", [JSON.stringify({ vibeterm: { transferSourceHold: hold } }), sessionID])
  await Bun.write(archive, foreignArchive(newPartID))
  const foreign = importFile(source.path, archive)
  expect(`${foreign.stdout}\n${foreign.stderr}`).toContain("being moved to mini (transfer job_fixture)")
  expect(foreign.exitCode).not.toBe(0)
  expect(db.query("SELECT id FROM session WHERE id = ?").get(foreignID)).toBeNull()
  expect(db.query("SELECT id FROM part WHERE id = ?").get(newPartID)).toBeNull()

  await Bun.write(archive, foreignArchive(partID))
  const duplicate = importFile(source.path, archive)
  expect(duplicate.exitCode, duplicate.stderr.toString()).toBe(0)
  expect(db.query("SELECT session_id, message_id FROM part WHERE id = ?").get(partID)).toEqual({
    session_id: sessionID,
    message_id: messageID,
  })
}, 120_000)
