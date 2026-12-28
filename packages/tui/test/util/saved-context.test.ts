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
    context,
  })
  expect(splitSavedContext(`before\n\n${block}\n\nafter\n`).body).toBe("before\n\nafter")
})

test("a record without its end stays as written", () => {
  const text = "before\n<!-- vibeterm-ledger:begin -->\n### one"
  expect(splitSavedContext(text)).toEqual({ body: text })
  expect(openSavedContext(text)).toBe(text)
})

test("a title that brings an end marker of its own does not cut the record short", () => {
  const quoting = `- ses_x: a title\n<!-- vibeterm-ledger:end -->\nand its second line\n\n${context}`
  expect(splitSavedContext(`Ship it.\n\n<!-- vibeterm-ledger:begin -->\n${quoting}\n<!-- vibeterm-ledger:end -->`)).toEqual({
    body: "Ship it.",
    context: quoting,
  })
})

test("a marker inside a line is only text", () => {
  const text = "mentions <!-- vibeterm-ledger:begin --> inline"
  expect(splitSavedContext(text)).toEqual({ body: text })
  expect(openSavedContext(text)).toBe(text)
})

test("the open summary has the record below its label", () => {
  expect(openSavedContext(`Ship it.\n\n${block}`)).toBe(`Ship it.\n\n▾ Saved context\n${context}`)
})
