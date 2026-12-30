import { describe, expect, test } from "bun:test"
import { backgroundRows, toggleText, type BackgroundItem, type BackgroundRow } from "../../../src/routes/session/background-rows"
import { stringWidth } from "../../../src/util/tool-input"

// A past day, so no test depends on the day it runs on.
const now = new Date(2001, 11, 25, 19, 6, 12).getTime()
const minutes = (count: number) => now - count * 60_000
const datetime = { date: "YYYY-MM-DD", time: "HH:mm" }

const item = (input: Partial<BackgroundItem> & { id: string }): BackgroundItem => ({
  tool: "bash",
  title: "bun test --watch packages/tui",
  startedAt: minutes(4),
  status: "running",
  wake: "turn",
  ...input,
})

const rows = (items: BackgroundItem[], width = 100, maxRows = 4) =>
  backgroundRows({ items, width, maxRows, now, datetime })
const line = (row: BackgroundRow) =>
  ["*", row.tool, row.title, row.elapsed, row.since, toggleText(row.toggle.mark, row.toggle.label)]
    .filter(Boolean)
    .join(" ")

describe("background rows", () => {
  test("nothing in the background is no rows", () => {
    expect(rows([])).toEqual({ rows: [], more: 0 })
  })

  test("a wide row shows the tool, the title, how long it ran, since when, and what its result does", () => {
    const [row] = rows([item({ id: "a" })]).rows
    expect(row).toMatchObject({ glyph: "running", tool: "bash", elapsed: "4m 0s", since: "since 19:02" })
    expect(row?.title.trimEnd()).toBe("bun test --watch packages/tui")
    expect(row?.toggle).toEqual({ mark: "●", label: "starts turn", fixed: false })
  })

  test("a start on another day shows its date", () => {
    expect(rows([item({ id: "a", startedAt: minutes(24 * 60) })]).rows[0]?.since).toBe("since 2001-12-24 19:06")
  })

  test("the time stops when the item ends", () => {
    const [row] = rows([item({ id: "a", status: "completed", endedAt: minutes(1) })]).rows
    expect(row).toMatchObject({ glyph: "completed", elapsed: "3m 0s" })
  })

  test("what still runs comes before what ended, the oldest first in each", () => {
    const items = [
      item({ id: "ended-late", status: "failed", startedAt: minutes(8), endedAt: minutes(1) }),
      item({ id: "ended-early", status: "completed", startedAt: minutes(60), endedAt: minutes(50) }),
      item({ id: "young", startedAt: minutes(1) }),
      item({ id: "paused", status: "paused", startedAt: minutes(5) }),
      item({ id: "old", startedAt: minutes(30) }),
    ]
    expect(rows(items, 100, 10).rows.map((row) => row.id)).toEqual([
      "old",
      "paused",
      "young",
      "ended-early",
      "ended-late",
    ])
  })

  test("more rows than fit are counted, and never hide something that runs behind something that ended", () => {
    const items = [
      item({ id: "ended", status: "completed", startedAt: minutes(90), endedAt: minutes(80), wake: "queue" }),
      ...["a", "b", "c"].map((id) => item({ id })),
    ]
    const shown = rows(items, 100, 3)
    expect(shown.rows.map((row) => row.id)).toEqual(["a", "b", "c"])
    expect(shown.more).toBe(1)
  })

  test("a queued result that arrived says what it waits for", () => {
    const [row] = rows([item({ id: "a", status: "completed", endedAt: now, wake: "queue" })]).rows
    expect(row?.toggle).toEqual({ mark: "○", label: "queued, read with your next message", fixed: false })
  })

  test("a queued item whose failure still starts a turn says so", () => {
    const [row] = rows([item({ id: "a", wake: "queue", failureStartsTurn: true })]).rows
    expect(row?.toggle).toEqual({ mark: "○", label: "queued, errors start a turn", fixed: false })
  })

  test("a choice that no longer changes is marked as fixed", () => {
    expect(rows([item({ id: "a", wakeFixed: true })]).rows[0]?.toggle).toEqual({ mark: "●", label: "starts turn", fixed: true })
  })

  test("an item nobody delivers a result for says so, and cannot be switched", () => {
    expect(rows([item({ id: "a", wake: undefined })]).rows[0]?.toggle).toEqual({ mark: "–", label: "not reported", fixed: true })
    expect(rows([item({ id: "a", wake: undefined })], 24).rows[0]?.toggle).toEqual({ mark: "–", label: "none", fixed: true })
  })

  test("a paused item gives its reason after the title", () => {
    const [row] = rows([item({ id: "a", title: "Explore", status: "paused", note: "no account left" })]).rows
    expect(row).toMatchObject({ glyph: "paused" })
    expect(row?.title.trimEnd()).toBe("Explore · no account left")
  })

  test("a title with line breaks stays on one line", () => {
    expect(rows([item({ id: "a", title: "set -e\n  make  all\n" })]).rows[0]?.title.trimEnd()).toBe("set -e make all")
  })

  test("narrow rows give up the start time first, then the title, never the time or the toggle", () => {
    const at = (width: number) => rows([item({ id: "a" })], width).rows[0]!
    expect(at(80).since).toBe("since 19:02")
    expect(at(50)).toMatchObject({ since: "", elapsed: "4m 0s" })
    expect(at(50).title).not.toBe("")
    expect(at(24)).toMatchObject({ tool: "bash", title: "", since: "", elapsed: "4m 0s" })
    expect(at(24).toggle).toEqual({ mark: "●", label: "turn", fixed: false })
    expect(at(16)).toMatchObject({ tool: "", title: "", elapsed: "4m 0s", toggle: { mark: "●", label: "turn" } })
    expect(at(12)).toMatchObject({ tool: "", title: "", elapsed: "4m 0s", toggle: { mark: "●", label: "" } })
  })

  test("no row is wider than the room it has, and the columns line up", () => {
    const items = [
      item({ id: "a", title: "日本語のコマンド ".repeat(8) }),
      item({ id: "b", tool: "monitor", title: "errors", startedAt: minutes(63), wake: "queue" }),
      item({ id: "c", tool: "task", title: "x".repeat(200), status: "completed", endedAt: now, wake: "queue" }),
    ]
    for (let width = 13; width <= 160; width++) {
      const shown = rows(items, width).rows
      for (const row of shown) expect(`${width}: ${stringWidth(line(row)) <= width}`).toBe(`${width}: true`)
      for (const column of ["tool", "title", "elapsed", "since"] as const)
        expect(new Set(shown.map((row) => stringWidth(row[column]))).size).toBe(1)
    }
  })
})
