import { Database } from "bun:sqlite"
import { strict } from "node:assert"

// Run in a separate process with the same scratch DB as the real worker.
const [, , path, sessionID, fence] = process.argv
strict.ok(path && sessionID && fence)
const db = new Database(path, { readwrite: true })
try {
  db.run("PRAGMA busy_timeout = 1000")
  const stage = db.transaction(() =>
    db.run(
      `UPDATE session
       SET metadata = json_set(coalesce(metadata, '{}'), '$.vibeterm',
         json_patch(coalesce(json_extract(metadata, '$.vibeterm'), '{}'), json(?)))
       WHERE id = ?
         AND json_type(metadata, '$.vibeterm.approvedCallbackClaim') IS NULL
         AND json_type(metadata, '$.vibeterm.transferPending') IS NULL
         AND json_type(metadata, '$.vibeterm.transferHome') IS NULL`,
      [fence, sessionID],
    ).changes,
  )
  console.log(stage.immediate() === 1 ? "held" : "blocked")
} finally {
  db.close()
}
