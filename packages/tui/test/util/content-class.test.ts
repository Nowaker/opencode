import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

// A byte copy of Vibeterm's `_lib/content-class/deliveries.ts`, the one list of its deliveries and
// whether a person's words are under each. A change starts there and is copied here whole, this
// hash with it.
const CANONICAL = "77aa7e31b135ce023cbebd992d998d96f1e28eb602b677e92088e6bd91eade64"

test("deliveries.ts is the canonical copy", () => {
  const bytes = readFileSync(new URL("../../src/util/content-class/deliveries.ts", import.meta.url))
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(CANONICAL)
})
