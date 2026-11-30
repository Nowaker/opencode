import { expect, test } from "bun:test"
import { genericOutputIsData } from "../../src/util/generic-output"
import { OUTPUT_LANGUAGE_LIMIT } from "../../src/util/tool-output"

test("prose a tool wrote is not data, even when it opens with a time", () => {
  expect(genericOutputIsData("Deployed at 2026-11-28T09:30Z, retried 05:57Z.")).toBe(false)
  expect(genericOutputIsData("2026-11-28T09:15Z the deploy started")).toBe(false)
  expect(genericOutputIsData("Deploy started.\nIt finished at 2026-11-28T09:16Z.")).toBe(false)
})

test("JSON, diffs, search lines, fenced docs and logs are data", () => {
  expect(genericOutputIsData('{"deployed": "2026-11-28T09:00Z"}')).toBe(true)
  expect(genericOutputIsData("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-05:57Z\n+06:00Z")).toBe(true)
  expect(genericOutputIsData("src/a.ts:12: at 2026-11-28T09:20Z\nsrc/b.ts:3: at 2026-11-28T09:21Z")).toBe(true)
  expect(genericOutputIsData("Run it:\n```sh\ndate -u +%H:%MZ\n```")).toBe(true)
  expect(genericOutputIsData("2026-11-28T09:15Z started\n[05:57Z] finished\nsummary")).toBe(true)
})

test("output past the size limit is never read, so it counts as data", () => {
  expect(genericOutputIsData("a".repeat(OUTPUT_LANGUAGE_LIMIT + 1))).toBe(true)
})
