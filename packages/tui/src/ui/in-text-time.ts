import { CodeRenderable, TextAttributes, TextBufferRenderable, type Renderable, type TextChunk } from "@opentui/core"
import { createEffect, on } from "solid-js"
import { findInTextTimes, type InTextTime } from "../util/in-text-time/index.ts"
import { localDay } from "../util/day"
import { Locale, type DateTimeFormat } from "../util/locale"
import { viewerTimeZone } from "../util/viewer-time-zone"
import { logicalText } from "./text-click"

// Times written in text (by the AI, a tool, a notice) are drawn on the viewer's clock and keep what
// was written underneath: a copy made in the TUI returns the written text, and a click on the time
// says what it was. The detector decides what counts as a time and never matches code, so the
// renderer only maps each match from the source to the text on screen.

// A shown time, in UTF-16 offsets of the text on screen.
export type ShownTime = { readonly start: number; readonly end: number; readonly time: InTextTime }

// Where each written time shows in `display`, the text the source became on screen (markup hidden,
// code kept). Concealment drops and inserts markers but never edits a time, so the k-th written copy
// of a time's text is the k-th one on screen; when the two counts differ (a hidden image address held
// a copy, or hiding markers joined one), the time stays as written.
export function locate(source: string, display: string, createdAt?: number): ShownTime[] {
  const times = findInTextTimes(source, createdAt)
  if (times.length === 0) return []
  const shown: ShownTime[] = []
  const counts = new Map<string, { source: number[]; display: number[] }>()
  for (const time of times) {
    let found = counts.get(time.original)
    if (!found) {
      found = { source: positions(source, time.original), display: positions(display, time.original) }
      counts.set(time.original, found)
    }
    if (found.source.length !== found.display.length) continue
    const start = found.display[found.source.indexOf(time.start)]
    if (start === undefined) continue
    shown.push({ start, end: start + time.original.length, time })
  }
  shown.sort((a, b) => a.start - b.start)
  return shown.filter((item, index) => index === 0 || item.start >= shown[index - 1].end)
}

function positions(text: string, needle: string) {
  const found: number[] = []
  for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) found.push(index)
  return found
}

// How a time reads on the viewer's clock. Reads the viewer zone and day, so a computation using it
// re-runs at the viewer's midnight or when the viewer moves.
export function label(time: InTextTime, format?: DateTimeFormat) {
  return Locale.inTextTime(time.instant, format, writtenDigits(time))
}

// How many fraction digits a time was written with, or undefined when it has no seconds.
function writtenDigits(time: InTextTime) {
  if (time.precision === "minute") return undefined
  if (time.precision === "second") return 0
  return /:\d{2}\.(\d+)/.exec(time.original)?.[1].length ?? 3
}

export type Segment = { readonly text: string; readonly time?: InTextTime }

// Plain text as segments to draw, with the times on the viewer's clock, and where each shows.
export function localizeText(text: string, createdAt?: number, format?: DateTimeFormat) {
  return localizeShown(text, locate(text, text, createdAt), format)
}

// `text` as segments with the times `found` in it (see `locate`) on the viewer's clock.
export function localizeShown(text: string, found: readonly ShownTime[], format?: DateTimeFormat) {
  const segments: Segment[] = []
  const spans: ShownTime[] = []
  let at = 0
  let length = 0
  for (const item of found) {
    if (item.start > at) {
      segments.push({ text: text.slice(at, item.start) })
      length += item.start - at
    }
    const shown = label(item.time, format)
    segments.push({ text: shown, time: item.time })
    spans.push({ start: length, end: length + shown.length, time: item.time })
    length += shown.length
    at = item.end
  }
  if (at < text.length) segments.push({ text: text.slice(at) })
  return { text: segments.map((segment) => segment.text).join(""), segments, spans }
}

// A title for plain output (the exit summary), at most `length` characters: `title` with its times on
// the viewer's clock, and `written`, the title as written, when a time converted. A title records no
// write time, so a bare time stays as written. Each is cut before a time rather than inside one.
export function localizeTitle(title: string, length: number, format?: DateTimeFormat) {
  const local = localizeText(title, undefined, format)
  if (local.spans.length === 0) return { title: cut(title, [], length) }
  return { title: cut(local.text, local.spans, length), written: cut(title, locate(title, title), length) }
}

function cut(text: string, times: readonly { start: number; end: number }[], length: number) {
  if (text.length <= length) return text
  let at = length - 1
  for (const time of times) if (time.start < at && at < time.end) at = time.start
  return text.slice(0, at).trimEnd() + "…"
}

// Styled chunks with each located time replaced by one underlined chunk on the viewer's clock, in the
// style of the chunk it starts in.
export function localizeChunks(chunks: TextChunk[], source: string, createdAt?: number, format?: DateTimeFormat) {
  const display = chunks.map((chunk) => chunk.text).join("")
  const found = locate(source, display, createdAt)
  if (found.length === 0) return { chunks, text: display, spans: [] as ShownTime[] }
  const out: TextChunk[] = []
  const spans: ShownTime[] = []
  let next = 0
  let position = 0
  let length = 0
  const push = (chunk: TextChunk, text: string) => {
    if (!text) return
    out.push({ ...chunk, text })
    length += text.length
  }
  for (const chunk of chunks) {
    const end = position + chunk.text.length
    let at = position
    while (at < end) {
      const item = found[next]
      if (!item || item.start >= end) {
        push(chunk, chunk.text.slice(at - position))
        at = end
        break
      }
      if (at < item.start) {
        push(chunk, chunk.text.slice(at - position, item.start - position))
        at = item.start
      }
      if (at === item.start) {
        const shown = label(item.time, format)
        spans.push({ start: length, end: length + shown.length, time: item.time })
        push({ ...chunk, attributes: (chunk.attributes ?? 0) | TextAttributes.UNDERLINE }, shown)
      }
      // The rest of a time that runs across chunks is already drawn.
      at = Math.min(end, item.end)
      if (at === item.end) next++
    }
    position = end
  }
  return { chunks: out, text: out.map((chunk) => chunk.text).join(""), spans }
}

// What each renderable shows a time in, to give back the written text on copy and say what was
// written on click. Kept with the exact text it was drawn for: any other text (raw text before the
// first highlight, a newer stream chunk) has no times.
type Shown = { text: string; spans: readonly ShownTime[]; click: boolean }
const shown = new WeakMap<TextBufferRenderable, Shown>()

export function record(target: TextBufferRenderable, text: string, spans: readonly ShownTime[], click = true) {
  const known = shown.has(target)
  shown.set(target, { text, spans, click })
  if (known) return
  // OpenTUI's selection asks each selected renderable for its text, so every copy made in the TUI
  // (drag, copy on select, ctrl+c) reads the written text. A terminal's own selection reads the screen.
  const native = target.getSelectedText.bind(target)
  target.getSelectedText = () => written(target, native())
}

function current(target: TextBufferRenderable) {
  const entry = shown.get(target)
  if (!entry || entry.spans.length === 0 || target.isDestroyed || target.plainText !== entry.text) return
  return entry
}

function written(target: TextBufferRenderable, selected: string) {
  const entry = selected ? current(target) : undefined
  const range = entry && target.getSelection()
  if (!entry || !range) return selected
  const start = textIndex(entry.text, range.start)
  const end = textIndex(entry.text, range.end)
  // The selection's cell offsets map to these characters only if they read back as OpenTUI's own.
  if (entry.text.slice(start, end) !== selected) return selected
  let out = ""
  let at = start
  for (const span of entry.spans) {
    if (span.end <= start || span.start >= end) continue
    // A time selected in part copies whole: part of a converted time was never written.
    if (span.start > at) out += entry.text.slice(at, span.start)
    out += span.time.original
    at = span.end
  }
  return out + entry.text.slice(at, end)
}

// The UTF-16 index of a selection offset, which counts cells and one per line break.
function textIndex(text: string, offset: number) {
  let cells = 0
  let index = 0
  for (const { segment } of graphemes.segment(text)) {
    if (cells >= offset) break
    cells += segment === "\n" ? 1 : Bun.stringWidth(segment)
    index += segment.length
  }
  return index
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

// The time under a pointer, if what was clicked shows one.
export function timeUnder(event: { x: number; y: number; target: Renderable | null }, clickOnly = false) {
  const target = event.target
  if (!(target instanceof TextBufferRenderable)) return
  const entry = current(target)
  if (!entry || (clickOnly && !entry.click)) return
  const line = logicalText(target, event)
  if (!line) return
  const lines = entry.text.split("\n")
  let index = lines.slice(0, line.line).reduce((sum, text) => sum + text.length + 1, 0)
  index += textIndex(line.text, line.column)
  return entry.spans.find((span) => index >= span.start && index < span.end)?.time
}

// What a clicked time was: as written, in UTC, on the viewer's clock and how long ago.
export function describe(time: InTextTime, now = Date.now(), format?: DateTimeFormat) {
  const zone = viewerTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const local = `${Locale.date(time.instant, format)} ${Locale.writtenTime(time.instant, format, writtenDigits(time))} ${Locale.zoneName(time.instant)}`
  const lines = [
    `Written: ${time.original}`,
    `UTC: ${new Date(time.instant).toISOString()}`,
    `Your time: ${local} (${zone})`,
    `Relative: ${relative(time.instant - now)}`,
  ]
  if (time.inferredDate) lines.push("Date: not written; taken from the message's UTC date")
  return lines.join("\n")
}

const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000_000],
  ["month", 2_592_000_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
]

function relative(delta: number) {
  for (const [unit, size] of UNITS) {
    if (Math.abs(delta) >= size) return relativeFormat.format(Math.trunc(delta / size), unit)
  }
  return relativeFormat.format(Math.trunc(delta / 1000), "second")
}

type Chunks = NonNullable<CodeRenderable["onChunks"]>
type Input = { createdAt: () => number | undefined; format: () => DateTimeFormat | undefined }

// Converts the times in a markdown `<code>` (reasoning) or every prose block of a `<markdown>`. A
// `<markdown>` creates and replaces its blocks as it streams, so new ones are found before each frame.
// Only blocks drawn as markdown prose are converted: they are the ones OpenTUI gives a chunk hook
// (its link detection), which fenced code never has.
export function localizeMarkdown(input: Input) {
  const hooked = new WeakMap<CodeRenderable, number>()
  const bases = new WeakMap<CodeRenderable, Chunks | undefined>()
  let generation = 0
  let root: Renderable | undefined
  // Chunks are converted outside any computation, so the viewer zone, day and format are watched here.
  createEffect(on([viewerTimeZone, () => localDay.read(), input.format, input.createdAt], () => refresh(), { defer: true }))

  const hook = (code: CodeRenderable) => {
    if (hooked.get(code) === generation) return
    const base = hooked.has(code) ? bases.get(code) : code.onChunks
    bases.set(code, base)
    hooked.set(code, generation)
    code.onChunks = async function (this: CodeRenderable, chunks, context) {
      const linked = (base ? await base.call(this, chunks, context) : undefined) ?? chunks
      const result = localizeChunks(linked, context.content, input.createdAt(), input.format())
      record(this, result.text, result.spans)
      return result.chunks
    }
  }
  // Redraws every time on the viewer's clock, after the viewer zone, the day or the format changed.
  function refresh() {
    generation++
    if (!root || root.isDestroyed) return
    if (root instanceof CodeRenderable) hook(root)
    else walk(root)
    root.requestRender()
  }
  const walk = (renderable: Renderable) => {
    for (const child of renderable.getChildren()) {
      if (child instanceof CodeRenderable) {
        if (child.filetype === "markdown" && (hooked.has(child) || child.onChunks)) hook(child)
        continue
      }
      walk(child)
    }
  }
  return {
    // Ref for a `<markdown>` or a markdown `<code>`.
    ref(renderable: Renderable) {
      root = renderable
      if (renderable instanceof CodeRenderable) return hook(renderable)
      renderable.renderBefore = function () {
        walk(this)
      }
      walk(renderable)
    },
    refresh,
  }
}

export type { InTextTime }
