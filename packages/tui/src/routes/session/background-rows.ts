import type { BackgroundItem } from "@opencode-ai/sdk/v2"
import { Locale } from "../../util/locale"
import { stringWidth, truncate } from "../../util/tool-input"

export type { BackgroundItem }

/** One line of the background section. The text columns are padded, so they line up between rows. */
export type BackgroundRow = {
  readonly id: string
  readonly glyph: BackgroundItem["status"]
  readonly tool: string
  readonly title: string
  readonly elapsed: string
  readonly since: string
  /** What the item's result does. The mark is a dash when nobody delivers it. */
  readonly toggle: {
    readonly mark: "●" | "○" | "–"
    /** Empty where only the mark has room. */
    readonly label: string
    /** Nobody can switch it, or no more. */
    readonly fixed: boolean
  }
}

/** Cells between the columns from the running time on; the ones before it are one apart. */
export const COLUMN_GAP = 2
/** A shorter title gives its cells to the other columns; a longer one keeps at least these before they give way. */
const TITLE_KEEPS = 20
const TITLE_MIN = 4

export const isEnded = (item: BackgroundItem) => item.status !== "running" && item.status !== "paused"

/** What still runs before what ended, the oldest first in each, so a row stays where it is. */
export function sortBackground(items: readonly BackgroundItem[]) {
  return items.toSorted((a, b) => Number(isEnded(a)) - Number(isEnded(b)) || a.startedAt - b.startedAt)
}

/** What an item's result does, in full. */
export function wakeLabel(item: BackgroundItem) {
  if (!item.wake) return "not reported"
  if (item.wake === "turn") return "starts turn"
  if (isEnded(item)) return "queued, read with your next message"
  return item.failureStartsTurn ? "queued, errors start a turn" : "queued"
}

export const wakeMark = (item: BackgroundItem) => (!item.wake ? "–" : item.wake === "turn" ? "●" : "○")

const labels = {
  full: wakeLabel,
  plain: (item: BackgroundItem) => (item.wake === "queue" ? "queued" : wakeLabel(item)),
  short: (item: BackgroundItem) => (!item.wake ? "none" : item.wake === "turn" ? "turn" : "queue"),
  none: () => "",
}

// What a row gives up as it gets narrower, in order. The glyph, the running time and the toggle always stay.
const steps = [
  { since: true, tool: true, label: labels.full },
  { since: false, tool: true, label: labels.full },
  { since: false, tool: true, label: labels.plain },
  { since: false, tool: true, label: labels.short },
  { since: false, tool: false, label: labels.short },
  { since: false, tool: false, label: labels.none },
] as const

export const toggleText = (mark: string, label: string) => (label ? `${mark} ${label}` : mark)

export function backgroundRows(input: {
  readonly items: readonly BackgroundItem[]
  readonly width: number
  readonly maxRows: number
  readonly now: number
  readonly datetime?: Locale.DateTimeFormat
}): { rows: BackgroundRow[]; more: number } {
  const shown = sortBackground(input.items)
    .slice(0, input.maxRows)
    .map((item) => ({
      item,
      title: [item.title, item.note].filter(Boolean).join(" · ").replace(/\s+/g, " ").trim(),
      elapsed: Locale.stopwatch((item.endedAt ?? input.now) - item.startedAt),
      since: `since ${Locale.timeAfter(item.startedAt, input.now, input.datetime)}`,
    }))
  const widest = (text: (row: (typeof shown)[number]) => string) =>
    Math.max(0, ...shown.map((row) => stringWidth(text(row))))
  const tool = widest((row) => row.item.tool)
  const elapsed = widest((row) => row.elapsed)
  const since = widest((row) => row.since)
  const title = widest((row) => row.title)

  const layouts = steps.map((step) => {
    const toggle = widest((row) => toggleText(wakeMark(row.item), step.label(row.item)))
    const fixed =
      1 +
      (step.tool ? 1 + tool : 0) +
      (step.tool ? COLUMN_GAP : 1) +
      elapsed +
      (step.since ? COLUMN_GAP + since : 0) +
      COLUMN_GAP +
      toggle
    // The title also needs the cell before it.
    return { ...step, spare: input.width - fixed, room: step.tool ? input.width - fixed - 1 : 0 }
  })
  const layout =
    layouts.find((step) => step.room >= Math.min(title, TITLE_KEEPS)) ??
    layouts.find((step) => !step.since && (step.label === labels.short || step.label === labels.none) && step.spare >= 0) ??
    layouts[layouts.length - 1]
  const room = layout.room >= TITLE_MIN ? layout.room : 0

  return {
    rows: shown.map((row) => ({
      id: row.item.id,
      glyph: row.item.status,
      tool: layout.tool ? pad(row.item.tool, tool) : "",
      title: room ? pad(truncate(row.title, room), room) : "",
      elapsed: " ".repeat(elapsed - stringWidth(row.elapsed)) + row.elapsed,
      since: layout.since ? pad(row.since, since) : "",
      toggle: {
        mark: wakeMark(row.item),
        label: layout.label(row.item),
        fixed: !row.item.wake || row.item.wakeFixed === true,
      },
    })),
    more: Math.max(0, input.items.length - input.maxRows),
  }
}

function pad(text: string, width: number) {
  return text + " ".repeat(Math.max(0, width - stringWidth(text)))
}
