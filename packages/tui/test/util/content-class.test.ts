import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

// A byte copy of Vibeterm's `_lib/content-class/deliveries.ts`, the one list of its deliveries and
// whether a person's words are under each. A change starts there and is copied here whole, this
// hash with it.
const CANONICAL = "d733c8b5da73bcda9a65b87cf0d510070bf6f83938b8265e2e70e43e16f9bb10"

test("deliveries.ts is the canonical copy", () => {
  const bytes = readFileSync(new URL("../../src/util/content-class/deliveries.ts", import.meta.url))
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(CANONICAL)
})
