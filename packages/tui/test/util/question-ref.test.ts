import { createHash } from "node:crypto"
import { expect, test } from "bun:test"

test("the vendored question parser matches its canonical Git blob byte for byte", async () => {
  // From the fork root, compare against the pinned source in an opencode-tools checkout:
  // git -C "$OPENCODE_TOOLS_CHECKOUT" show b034e1f18ee24b449c3ef30436fe1703fad7e8fb:_lib/vibeterm-questions/question-ref.ts | cmp - packages/tui/src/util/question-ref.ts
  const bytes = await Bun.file(new URL("../../src/util/question-ref.ts", import.meta.url)).arrayBuffer()
  const blob = createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(new Uint8Array(bytes)).digest("hex")
  expect(blob).toBe("ef9e03051514cf44d4e5c20c7d56fa36a282b69a")
})
