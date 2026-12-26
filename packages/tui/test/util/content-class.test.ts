import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

// A byte copy of Vibeterm's `_lib/content-class/deliveries.ts`, the one list of its deliveries and
// whether a person's words are under each. A change starts there and is copied here whole, this
// hash with it.
const CANONICAL = "3ae61c7b8e7fbeac628fe3e0bb18b0196cfa1e1858611d6e07268586955980ec"

test("deliveries.ts is the canonical copy", () => {
  const bytes = readFileSync(new URL("../../src/util/content-class/deliveries.ts", import.meta.url))
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(CANONICAL)
})
