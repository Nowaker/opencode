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

/** The hint of a part that is open. Every other hint belongs to a part that is not. */
export const COLLAPSE_HINT = "Click to collapse"

type Collapsed = {
  /** The hint this text starts with, such as "Click to expand". An expanded copy leaves it out with what it stands for. */
  readonly hint?: string
  /** The box around the hint and the part it stands for. */
  readonly around?: Renderable
  /** What stands here once expanded. On a hint's text it is the part of which nothing shows but the hint. */
  readonly full?: string
  /** How many lines of `full` the screen does not show whole. */
  readonly hiddenLines?: number
}

const collapsed = new WeakMap<Renderable, () => Collapsed | undefined>()
const transcripts = new WeakSet<Renderable>()

/** Says what `target` stands for. `read` runs when something is copied, and answers nothing while the part is open. */
export function markCollapsed(target: Renderable, read: () => Collapsed | undefined) {
  collapsed.set(target, read)
}

/** Says that `target` holds the chat. Only text inside it copies as it is cut off; any other copies whole. */
export function markTranscript(target: Renderable) {
  transcripts.add(target)
}

/**
 * The selected text in `mode`, and how many hidden lines the selection passed over without taking them. A collapsed part
 * is taken in full once everything the screen shows of it is selected, and as shown otherwise.
 */
export function selectedText(selection: Pick<Selection, "getSelectedText">, mode: TuiConfig.CopyMode) {
  const skipped = { lines: 0 }
  // Parts come from the top down, so a hint is read after what is above it in its box.
  const taken: Renderable[] = []
  const cut: Renderable[] = []
  const text = selection.getSelectedText({
    clips: (target) => within(target, (box) => transcripts.has(box)),
    edit: (target, shown) => {
      const part = collapsed.get(target)?.()
      const hint = part?.hint
      const beside = (list: readonly Renderable[]) =>
        list.some((other) => within(other, (box) => box === (part?.around ?? target.parent)))
      const incomplete = hint !== undefined && beside(cut)
      if (mode === "expanded" && shown.whole && !incomplete && (part?.full !== undefined || shown.hiddenLines > 0)) {
        taken.push(target)
        const full = part?.full ?? shown.full()
        return hint === undefined ? full : [full, withoutHint(shown.text, hint, 0)].filter(Boolean).join("\n\n")
      }
      skipped.lines += shown.hiddenLines
      if (shown.whole || CUT.test(shown.text)) skipped.lines += part?.hiddenLines ?? 0
      if (hint === undefined) {
        if (part?.full !== undefined || shown.hiddenLines > 0) cut.push(target)
        return
      }
      if (mode === "expanded" && (hint.endsWith(COLLAPSE_HINT) || (!incomplete && beside(taken))))
        return withoutHint(shown.text, hint, selectionStart(target))
    },
  })
  return { text, hiddenLines: skipped.lines }
}

function within(target: Renderable, holds: (box: Renderable) => boolean) {
  for (let box: Renderable | null = target; box; box = box.parent) if (holds(box)) return true
  return false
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
