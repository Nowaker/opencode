import { describe, expect, test } from "bun:test"
import { formatStage } from "../../src/prompt/stage"

const now = 1_000_000
const stage = {
  path: [
    { name: "session.turn", since: now - 200_000 },
    { name: "session.step", detail: "3 · anthropic/claude-opus-5-5", since: now - 150_000 },
    { name: "compaction.run", since: now - 140_000 },
    { name: "plugin.hook", detail: "experimental.session.compacting · opencode-compaction-retention", since: now - 134_000 },
  ],
}

describe("formatStage", () => {
  test("names the open work from outermost to innermost with the innermost's elapsed time", () => {
    expect(formatStage(stage, now, 200)).toBe(
      "step 3 › compaction › hook experimental.session.compacting · opencode-compaction-retention 2m 14s",
    )
  })

  test("drops the outermost text first when the line is narrow", () => {
    const text = formatStage(stage, now, 40)
    expect(text).toHaveLength(40)
    expect(text.startsWith("…")).toBe(true)
    expect(text.endsWith("opencode-compaction-retention 2m 14s")).toBe(true)
  })

  test("counts concurrent work and shows nothing without a stage", () => {
    const text = formatStage(
      {
        path: [{ name: "llm.request", detail: "openai/gpt-5", since: now - 3_000 }, { name: "llm.wait", since: now - 2_000 }],
        also: [{ name: "snapshot.track", since: now - 5_000 }],
      },
      now,
      200,
    )
    expect(text).toBe("request openai/gpt-5 › waiting for first byte 2s +1")
    expect(formatStage(undefined, now, 200)).toBe("")
    expect(formatStage(stage, now, 0)).toBe("")
  })

  test("shows an unknown span by its engine name", () => {
    expect(formatStage({ path: [{ name: "custom.work", detail: "x", since: now }] }, now, 200)).toBe("custom.work x")
  })
})
