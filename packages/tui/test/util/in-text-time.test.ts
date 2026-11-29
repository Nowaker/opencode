import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { findInTextTimes } from "../../src/util/in-text-time/index.ts"
import vectors from "../../src/util/in-text-time/vectors.json"

// The detector is a byte copy of Vibeterm's `_lib/in-text-time`, which owns the rule and the vectors.
// A change starts there and is copied here whole, these hashes with it.
const CANONICAL = {
  "index.ts": "a4ad3da4af3f5de9dbd1fda2b59ae52bbf5b6cf5ceaafb61dddc27cc46890201",
  "markdown.ts": "623351eaa66e37a2337a6c7181a5420ed4c60c9973a78d837786179d7a31e056",
  "vectors.json": "77e59b72ab95cb74a588c08b2c6eb817d1b2890eeffa683eeaaa61a5f0ac10ee",
}

test.each(Object.entries(CANONICAL))("%s is the canonical copy", (file, hash) => {
  const bytes = readFileSync(new URL(`../../src/util/in-text-time/${file}`, import.meta.url))
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash)
})

for (const { name, text, createdAt, expected } of vectors) {
  test(`shared vector: ${name}`, () => {
    expect<unknown>(findInTextTimes(text, createdAt)).toEqual(expected)
  })
}
