import { expect, test } from "bun:test"
import { openSavedContext, splitSavedContext } from "../../src/util/saved-context"

const context = [
  "Source: session ses_x; stored records: vibeterm_read_message <message-id>.",
  "",
  "## User Prompts",
  "### 2026-12-14 21:00 · msg_a",
  "> first",
  "> ### not a record, but quoted text",
  "## Commits",
  "### abc",
].join("\n")
const block = `<!-- vibeterm-ledger:begin -->\n\n${context}\n\n<!-- vibeterm-ledger:end -->`

test("the record at the end of a summary comes apart from its text", () => {
  expect(splitSavedContext(`  ## Goal\n\nShip it.\n\n${block}\n`)).toEqual({
    body: "  ## Goal\n\nShip it.",
    context: { label: "Saved context · 2 records", text: context },
  })
  expect(splitSavedContext(`before\n\n${block}\n\nafter\n`).body).toBe("before\n\nafter")
})

test("a record still being written runs to the end of the text", () => {
  expect(splitSavedContext("before\n<!-- vibeterm-ledger:begin -->\n### one")).toEqual({
    body: "before",
    context: { label: "Saved context · 1 record", text: "### one" },
  })
})

test("a marker inside a line is only text", () => {
  const text = "mentions <!-- vibeterm-ledger:begin --> inline"
  expect(splitSavedContext(text)).toEqual({ body: text })
  expect(openSavedContext(text)).toBe(text)
})

test("the open summary has the record below its label", () => {
  expect(openSavedContext(`Ship it.\n\n${block}`)).toBe(`Ship it.\n\n▾ Saved context · 2 records\n${context}`)
})
