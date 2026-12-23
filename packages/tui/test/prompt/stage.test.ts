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

  test("says which part of a long conversation is being summarized", () => {
    const path = [{ name: "compaction.run", since: now }, { name: "compaction.part", detail: "2 of 3", since: now - 5_000 }]
    expect(formatStage({ path }, now, 200)).toBe("compaction › part 2 of 3 5s")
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

  test("a wait sent to Meridian is Meridian's until its headers, then the model's", () => {
    const request = { name: "llm.request", detail: "anthropic/claude-opus-5-5", since: now - 300_000 }
    const meridian = formatStage({ path: [request, { name: "llm.wait", detail: "meridian", since: now - 285_000 }] }, now, 200)
    expect(meridian).toBe("request anthropic/claude-opus-5-5 › waiting for meridian 4m 45s")
    const flushed = { name: "llm.wait", detail: "meridian · meridian-info.flush=before-upstream", since: now - 285_000 }
    expect(formatStage({ path: [request, flushed] }, now, 200)).toBe(meridian)
    const model = formatStage({
      path: [
        request,
        { name: "llm.wait", detail: "meridian answered · meridian-info.attempts=2", since: now - 285_000 },
        { name: "llm.model", since: now - 12_000 },
      ],
    }, now, 200)
    expect(model).toBe("request anthropic/claude-opus-5-5 › waiting for model 12s")
  })

  test("names a wait for the database and how long it has lasted", () => {
    const path = [{ name: "session.step", detail: "3", since: now - 90_000 }, { name: "sqlite.wait", since: now - 75_000 }]
    expect(formatStage({ path }, now, 200)).toBe("step 3 › waiting for the database 1m 15s")
  })

  test("shows an unknown span by its engine name", () => {
    expect(formatStage({ path: [{ name: "custom.work", detail: "x", since: now }] }, now, 200)).toBe("custom.work x")
  })

  test("names the work that blocked the event loop beside the waiting stage, keeping half the row for the stage", () => {
    const blocked = {
      path: [
        { name: "session.step", detail: "1 · anthropic/claude-opus-5-5", since: now - 600_000 },
        { name: "llm.request", detail: "anthropic/claude-opus-5-5", since: now - 595_000 },
        { name: "llm.wait", since: now - 595_000 },
      ],
      blocked: {
        at: now - 1_000,
        ms: 62_000,
        by: "sqlite.query select message · 512 rows 26.7 MB < history.page < http.request GET /session/:ses/message · oh-my-openagent",
      },
    }
    const wide = formatStage(blocked, now, 400)
    expect(wide).toContain("waiting for first byte 9m 55s · blocked 1m 2s by sqlite.query select message")
    expect(wide.endsWith("oh-my-openagent")).toBe(true)
    const narrow = formatStage(blocked, now, 80)
    expect(narrow).toHaveLength(80)
    expect(narrow).toContain("waiting for first byte 9m 55s · blocked 1m 2s by sqlite")
    expect(narrow.endsWith("…")).toBe(true)
  })
})
