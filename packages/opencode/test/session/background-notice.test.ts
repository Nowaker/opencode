import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { isDeliveredNotice, isDerivedInput, isOmoNotice } from "@opencode-ai/core/v1/derived-input"
import { NOTICE_CASES } from "./background-notice-cases"

// A byte copy of Vibeterm's `_lib/background-notice/cases.ts`. A change starts there and is copied here whole, this hash
// with it.
const CANONICAL = "6a82db105ac71ff18ee6ce1da5b3154e9649ad09df8ba914165cb93a4a9d96bb"

test("background-notice-cases.ts is the canonical copy", () => {
  const bytes = readFileSync(new URL("./background-notice-cases.ts", import.meta.url))
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(CANONICAL)
})

test.each(NOTICE_CASES.map((item) => [item.name, item] as const))("%s", (_name, { is, part }) => {
  expect([isOmoNotice(part), isDeliveredNotice(part)]).toEqual([is === "own", is === "delivered"])
  expect(isDerivedInput([part])).toBe(is !== "none")
})

test("a notice beside something a person sent leaves the choice to them, and the old marker never does", () => {
  const typed = { type: "text", text: "why?" }
  const marked = { type: "text", text: "old\n<!-- OMO_INTERNAL_INITIATOR -->" }
  const receipt = { type: "text", text: "", synthetic: true, ignored: true }
  const reminder = { type: "text", text: "added by a plugin", synthetic: true }
  for (const { part } of NOTICE_CASES.filter(({ is }) => is !== "none")) {
    expect(isDerivedInput([part, receipt])).toBe(true)
    expect(isDerivedInput([part, reminder])).toBe(true)
    expect(isDerivedInput([part, typed])).toBe(false)
    expect(isDerivedInput([typed, part])).toBe(false)
    expect(isDerivedInput([part, { type: "file" }])).toBe(false)
    expect(isDerivedInput([part, marked, typed])).toBe(true)
  }
})
