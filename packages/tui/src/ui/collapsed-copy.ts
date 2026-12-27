import type { Renderable, Selection } from "@opentui/core"
import { createSignal } from "solid-js"
import type { TuiConfig } from "../config"

// What a copy takes from the parts of the transcript that are collapsed: what the screen shows of them, or all of them.

const [picked, setPicked] = createSignal<TuiConfig.CopyMode>()

/** The mode copies use now: the one picked in this TUI, which lasts until it exits, else tui.json's `copy_mode`. */
export function copyMode(config: Pick<TuiConfig.Info, "copy_mode">) {
  return picked() ?? config.copy_mode ?? "shown"
}

export function toggleCopyMode(config: Pick<TuiConfig.Info, "copy_mode">) {
  const next = copyMode(config) === "shown" ? "expanded" : "shown"
  setPicked(next === (config.copy_mode ?? "shown") ? undefined : next)
  return next
}

type Collapsed = {
  /** The hint this text starts with, such as "Click to expand". An expanded copy leaves it out. */
  readonly hint?: string
  /** What stands here once expanded. On a hint's text it is the part of which nothing shows but the hint. */
  readonly full?: string
  /** How many lines of `full` the screen does not show whole. */
  readonly hiddenLines?: number
}

const collapsed = new WeakMap<Renderable, () => Collapsed | undefined>()

/** Says what `target` stands for. `read` runs when something is copied, and answers nothing while the part is open. */
export function markCollapsed(target: Renderable, read: () => Collapsed | undefined) {
  collapsed.set(target, read)
}

/**
 * The selected text in `mode`, and how many hidden lines the selection passed over without taking them. A collapsed part
 * is taken in full only when the selection covers everything the screen shows of it.
 */
export function selectedText(selection: Pick<Selection, "getSelectedText">, mode: TuiConfig.CopyMode) {
  const skipped = { lines: 0 }
  const text = selection.getSelectedText((target, shown) => {
    const part = collapsed.get(target)?.()
    const hint = part?.hint
    if (mode === "expanded" && shown.whole && (part?.full !== undefined || shown.hiddenLines > 0)) {
      const full = part?.full ?? shown.full()
      return hint === undefined ? full : [full, withoutHint(shown.text, hint, 0)].filter(Boolean).join("\n\n")
    }
    skipped.lines += shown.hiddenLines
    if (shown.whole || CUT.test(shown.text)) skipped.lines += part?.hiddenLines ?? 0
    if (mode === "expanded" && hint !== undefined && part?.full === undefined)
      return withoutHint(shown.text, hint, selectionStart(target))
  })
  return { text, hiddenLines: skipped.lines }
}

/** What the toast says after a copy that left `hiddenLines` out. */
export function copiedMessage(hiddenLines: number) {
  if (hiddenLines === 0) return "Copied to clipboard"
  return `Copied to clipboard without ${hiddenLines} hidden ${hiddenLines === 1 ? "line" : "lines"}`
}

// The marks a preview puts where it cut lines out.
const CUT = /…|\(\d+ (?:more|earlier) lines?\)/

// A hint's text goes on after a separator with the time and duration, which stay.
function withoutHint(text: string, hint: string, start: number) {
  return text.slice(Math.max(0, hint.length + " · ".length - start))
}

function selectionStart(target: Renderable) {
  if (!("getSelection" in target) || typeof target.getSelection !== "function") return 0
  const range: unknown = target.getSelection()
  return typeof range === "object" && range !== null && "start" in range && typeof range.start === "number" ? range.start : 0
}
