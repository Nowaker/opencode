import { expect, test } from "bun:test"
import { splitLedger } from "../../../src/routes/session/ledger"

const ledger = [
  "<!-- vibeterm-ledger:begin -->",
  "Source: session ses_x; stored records: vibeterm_read_message <message-id>.",
  "## User Prompts",
  "### 2026-12-14 21:00 · msg_a",
  "> first",
  "## Session Interactions",
  "### vibeterm_prompt_session · 2026-12-14 21:06 · prt_b",
  "sent a note",
  "## Commits",
  "(none)",
  "<!-- vibeterm-ledger:end -->",
].join("\n")

test("splits the ledger off a summary and counts its records", () => {
  const split = splitLedger(`## Goal\n\nShip it.\n\n${ledger}\n`)
  expect(split?.narrative).toBe("## Goal\n\nShip it.")
  expect(split?.records).toBe(2)
  expect(split?.body.startsWith("Source: session ses_x")).toBe(true)
  expect(split?.body).not.toContain("vibeterm-ledger")
})

test("keeps text after the ledger in the narrative", () => {
  expect(splitLedger(`before\n${ledger}\nafter`)?.narrative).toBe("before\nafter")
})

test("a ledger still streaming runs to the end of the text", () => {
  const split = splitLedger("before\n<!-- vibeterm-ledger:begin -->\n### one\n### two")
  expect(split).toEqual({ narrative: "before", body: "### one\n### two", records: 2 })
})

test("text without a marker line has no ledger", () => {
  expect(splitLedger("mentions <!-- vibeterm-ledger:begin --> inline")).toBeUndefined()
})
