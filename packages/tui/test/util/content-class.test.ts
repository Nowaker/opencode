import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

// A byte copy of Vibeterm's `_lib/content-class/deliveries.ts`, the one list of its deliveries and
// whether a person's words are under each. A change starts there and is copied here whole, this
// hash with it.
const CANONICAL = "b2a9378a110e914275018c1c6fc178783961403d1e602437e96adb07a148a63f"

test("deliveries.ts is the canonical copy", () => {
  const bytes = readFileSync(new URL("../../src/util/content-class/deliveries.ts", import.meta.url))
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(CANONICAL)
})
