import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

// A byte copy of Vibeterm's `_lib/content-class/deliveries.ts`, the one list of its deliveries and
// whether a person's words are under each. A change starts there and is copied here whole, this
// hash with it.
const CANONICAL = "b5f1bfae57d5eddf42db7201f9d7241ae61a9f5d8ef2000fa795b61e3f5b2bf9"

test("deliveries.ts is the canonical copy", () => {
  const bytes = readFileSync(new URL("../../src/util/content-class/deliveries.ts", import.meta.url))
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(CANONICAL)
})
