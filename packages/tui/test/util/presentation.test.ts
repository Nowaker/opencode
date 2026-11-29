import { expect, test } from "bun:test"
import { sessionEpilogue } from "../../src/util/presentation"

test("formats session continuation summary", () => {
  const epilogue = sessionEpilogue({ title: "A session", sessionID: "ses_123" })
  expect(epilogue).toContain("A session")
  expect(epilogue).toContain("opencode -s ses_123")
})

test("a converted title shows what was written under it", () => {
  const epilogue = sessionEpilogue({ title: "Deploy 07:00 CST", written: "Deploy 2026-11-29T13:00Z", sessionID: "ses_123" })
  const rows = epilogue.split("\n")
  const at = rows.findIndex((row) => row.includes("Deploy 07:00 CST"))
  expect(rows[at + 1]).toContain("Written")
  expect(rows[at + 1]).toContain("Deploy 2026-11-29T13:00Z")
  expect(sessionEpilogue({ title: "A session", sessionID: "ses_123" })).not.toContain("Written")
})
