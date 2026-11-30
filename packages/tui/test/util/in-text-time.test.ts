import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { findInTextTimes } from "../../src/util/in-text-time/index.ts"
import vectors from "../../src/util/in-text-time/vectors.json"

// The detector is a byte copy of Vibeterm's `_lib/in-text-time`, which owns the rule and the vectors.
// A change starts there and is copied here whole, these hashes with it.
const CANONICAL = {
  "index.ts": "88e67fcadfa358c5bf9b199683208049ace8cee98b4de7592b32d5903267c3f5",
  "markdown.ts": "3de941ef9c37ee2a9922aa1402fb602a7868187f9f0065700539e43f81c3f528",
  "vectors.json": "78f1b79000868e9a6f328fc876e12cac250aab356bb03abf9253a2e43fd9dbfa",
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
