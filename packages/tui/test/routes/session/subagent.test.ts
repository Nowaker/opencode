import { describe, expect, test } from "bun:test"
import { subagentEntry, subagentOrder } from "../../../src/routes/session/subagent"

const child = (id: string, created: number, updated = created) => ({
  id,
  parentID: "ses_parent",
  time: { created, updated },
})

describe("subagentOrder", () => {
  const sessions = [
    { id: "ses_parent", time: { created: 0, updated: 0 } },
    child("ses_a", 400, 900),
    child("ses_b", 300, 950),
    child("ses_c", 200, 600),
    child("ses_d", 100, 100),
    { id: "ses_other", parentID: "ses_elsewhere", time: { created: 50, updated: 50 } },
  ]
  const busy = { ses_c: { type: "busy" as const }, ses_d: { type: "retry" as const } }

  test("created keeps opencode's order: oldest to newest", () => {
    expect(subagentOrder(sessions, "ses_parent", busy, "created").map((x) => x.id)).toEqual([
      "ses_d",
      "ses_c",
      "ses_b",
      "ses_a",
    ])
  })

  test("activity puts running subagents first, newest spawned last, then finished ones by last activity", () => {
    expect(subagentOrder(sessions, "ses_parent", busy, "activity").map((x) => x.id)).toEqual([
      "ses_d",
      "ses_c",
      "ses_b",
      "ses_a",
    ])
    const finished = { ses_a: { type: "busy" as const } }
    expect(subagentOrder(sessions, "ses_parent", finished, "activity").map((x) => x.id)).toEqual([
      "ses_a",
      "ses_b",
      "ses_c",
      "ses_d",
    ])
  })

  test("entry opens the newest running subagent, else the one active most recently", () => {
    const entry = (statuses: typeof busy | {}, order: "created" | "activity") =>
      subagentEntry(subagentOrder(sessions, "ses_parent", statuses, order), statuses, order)?.id
    expect(entry(busy, "activity")).toBe("ses_c")
    expect(entry({}, "activity")).toBe("ses_b")
  })

  test("entry under created opens the newest, as opencode does, whatever runs", () => {
    const ordered = subagentOrder(sessions, "ses_parent", busy, "created")
    expect(subagentEntry(ordered, busy, "created")?.id).toBe("ses_a")
  })
})
