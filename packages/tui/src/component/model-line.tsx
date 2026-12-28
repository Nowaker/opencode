import { StyledText, TextAttributes, type RGBA, type TextChunk, type TextRenderable } from "@opentui/core"
import { createMemo, createRenderEffect, type Accessor } from "solid-js"
import { selectedForeground, useTheme, type Theme } from "../context/theme"
import { findContrast } from "../routes/session/find-contrast"
import type { DialogSelectRow } from "../ui/dialog-select"
import { contrast } from "../util/contrast"
import { matchedPositions, searchWords, type SearchedModel } from "../util/model-search"
import { stringWidth } from "../util/tool-input"

/** What a model list's line shows. */
export type ModelLine = {
  readonly model: SearchedModel
  /** The model is called by its name, or by `provider/model`, which then names the provider too. */
  readonly label: "name" | "id"
  /** Names the provider after the model's name. */
  readonly provider?: boolean
  readonly note?: string
  /** At the right edge: a text, or the ID of this model. */
  readonly end?: string | SearchedModel
}

type Style = Pick<TextChunk, "fg" | "bg" | "attributes">

/** The search of a model list and how its lines are drawn, with the letters the search matched highlighted. */
export function createModelLines(query: Accessor<string>) {
  const { theme } = useTheme()
  const words = createMemo(() => searchWords(query()), [], { equals: (a, b) => a.join(" ") === b.join(" ") })
  const matches = createMemo(() => ({
    plain: matchStyle(theme, "plain"),
    highlighted: matchStyle(theme, "highlighted"),
    dimmed: matchStyle(theme, "dimmed"),
  }))
  return {
    words,
    draw: (line: ModelLine) => (row: DialogSelectRow) => {
      const parts = createMemo(() => layoutModelLine(line, words(), row.columns))
      const content = () => {
        const bold = row.state === "highlighted" ? TextAttributes.BOLD : TextAttributes.NONE
        return new StyledText(
          parts().flatMap((part) =>
            chunks(
              part,
              {
                fg: part.weak ? row.weakColor : row.color,
                attributes: part.weak === "end" ? TextAttributes.NONE : bold,
              },
              matches()[row.state],
            ),
          ),
        )
      }
      // The renderer turns a `content` prop into a plain string, so the colored text is set on the renderable.
      return (
        <text
          flexGrow={1}
          wrapMode="none"
          overflow="hidden"
          ref={(target: TextRenderable) => createRenderEffect(() => (target.content = content()))}
        />
      )
    },
  }
}

/** How matched letters are drawn on a row in this state, readable in every theme. */
export function matchStyle(theme: Theme, state: DialogSelectRow["state"]): Style {
  // Few themes have a color that reads on the highlighted row, so its own two colors swap.
  if (state === "highlighted") return block(theme.primary, selectedForeground(theme))
  const background = state === "dimmed" ? theme.backgroundElement : theme.backgroundPanel
  const color = [theme.accent, theme.secondary, theme.warning, theme.info, theme.success, theme.error].find(
    (item) =>
      ![theme.text, theme.textMuted, theme.primary].some((taken) => taken.equals(item)) &&
      (!background.a || contrast(item, background) >= 4.5),
  )
  if (color) return { fg: color, attributes: TextAttributes.BOLD | TextAttributes.UNDERLINE }
  return block(theme.backgroundPanel, theme.accent)
}

const block = (fg: RGBA, bg: RGBA): Style => ({ fg: findContrast(fg, bg), bg, attributes: TextAttributes.BOLD })

/** A stretch of a line. `marks` is as long as `text`, with a "^" under every matched letter. */
type Part = { readonly text: string; readonly marks: string; readonly weak?: "detail" | "end" }

const GAP = 2
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
// Fewer columns than these say nothing about an ID or a cut provider ID.
const MIN_ID = 12
const MIN_CUT = 6
// What a provider keeps beside a model too long for both.
const PROVIDER = 12
// What either end of a cut text keeps to be of use.
const MIN_END = 3

/**
 * The line's parts in `columns`. The provider is cut before the model, down to what still tells it from others. An ID
 * at the right edge has only the room the rest leaves it, and is left out if cut where the line names both already.
 */
function layoutModelLine(line: ModelLine, words: readonly string[], columns: number): Part[] {
  const model = line.model
  const part = (text: string, shown: Parameters<typeof matchedPositions>[2] = [], weak?: Part["weak"]): Part => {
    if (!words.length || !shown.length) return { text, marks: " ".repeat(text.length), weak }
    const matched = matchedPositions(model, words, shown)
    return {
      text,
      marks: Array.from({ length: text.length }, (_, index) => (matched.has(index) ? "^" : " ")).join(""),
      weak,
    }
  }
  const id = (of: SearchedModel, weak?: Part["weak"]) =>
    part(
      of.id.text,
      [
        { field: of.modelID, at: of.providerID.text.length + 1 },
        { field: of.providerID, at: 0 },
        { field: of.id, at: 0 },
      ],
      weak,
    )
  const text = typeof line.end === "string" ? part(line.end, [], "end") : undefined
  const room = columns - (text ? width(text) + GAP : 0)
  const note = line.note ? part(` ${line.note}`, [], "detail") : undefined

  const left = () => {
    if (line.label === "id") {
      const least = leastProvider(model.providerID.text, room) + 1 + stringWidth(model.modelID.text)
      const noted = note && least + width(note) <= room ? note : undefined
      return [shortenID(id(model), model, room - (noted ? width(noted) : 0)), ...(noted ? [noted] : [])]
    }
    const name = part(model.name.text, [{ field: model.name, at: 0 }])
    const provider = line.provider ? part(model.provider.text, [{ field: model.provider, at: 0 }], "detail") : undefined
    const least = provider ? leastProvider(provider.text, room) + 1 : 0
    const noted = note && width(name) + least + width(note) <= room ? note : undefined
    const free = room - (noted ? width(noted) : 0)
    const named = provider ? shorten(provider, Math.max(free - width(name) - 1, least - 1)) : undefined
    return [
      shorten(name, free - (named ? width(named) + 1 : 0)),
      ...(named ? [part(" "), named] : []),
      ...(noted ? [noted] : []),
    ]
  }
  const parts = left()
  const used = parts.reduce((sum, item) => sum + width(item), 0)
  const spare = columns - used - GAP
  const trailing = () => {
    if (!line.end || typeof line.end === "string") return
    const whole = id(line.end, "end")
    if (width(whole) <= spare) return whole
    if (line.provider || spare < MIN_ID) return
    // A heading names the provider of the line's own model, but not that of another one.
    return shortenID(whole, line.end, spare, line.end === model ? 0 : undefined)
  }
  const end = text ?? trailing()
  if (!end) return parts
  return [...parts, part(" ".repeat(Math.max(0, columns - used - width(end)))), end]
}

/** `provider/model` in `room` columns: the provider gives way first, down to `least` columns, then the model. */
function shortenID(id: Part, of: SearchedModel, room: number, least = leastProvider(of.providerID.text, room)) {
  if (width(id) <= room) return id
  const slash = of.providerID.text.length
  const model = slice(id, slash + 1)
  const provider = Math.max(least, room - width(model) - 1)
  if (provider < 1) return shorten(model, room)
  return join(
    join(shorten(slice(id, 0, slash), least || provider >= MIN_CUT ? provider : 1), slice(id, slash, slash + 1)),
    shorten(model, room - provider - 1),
  )
}

const leastProvider = (provider: string, room: number) =>
  Math.min(stringWidth(provider), PROVIDER, Math.floor(room / 3))

const ELLIPSIS: Part = { text: "…", marks: " " }

/** Cut in the middle, as the two ends tell most names apart, or elsewhere if that shows more of the matched letters. */
function shorten(part: Part, room: number): Part {
  if (width(part) <= room) return part
  if (room < 1) return slice(part, 0, 0)
  const cut = (start: number) => join(join(head(part, start), ELLIPSIS), tail(part, room - 1 - start))
  const middle = cut(Math.ceil((room - 1) / 2))
  const first = part.marks.indexOf("^")
  if (first === -1) return middle
  const last = part.marks.lastIndexOf("^") + 1
  const span = slice(part, first, last)
  const before = room - 1 - width(slice(part, first))
  const behind = width(slice(part, 0, last))
  const candidates = [
    middle,
    ...(room - 1 - behind >= (first ? MIN_END : 0) ? [cut(behind)] : []),
    ...(before >= (last < part.text.length ? MIN_END : 0) ? [cut(before)] : []),
    // The matched letters and the end: names that share a match often differ there.
    join(
      join(join(slice(part, 0, 0), first ? ELLIPSIS : slice(part, 0, 0)), head(span, room - 2)),
      join(ELLIPSIS, tail(slice(part, last), Math.max(0, room - 2 - width(span)))),
    ),
  ]
  return candidates.reduce((best, item) => (matched(item) > matched(best) ? item : best))
}

const matched = (part: Part) => part.marks.replaceAll(" ", "").length
const head = (part: Part, room: number) => slice(part, 0, fitting(characters(part.text), room))
const tail = (part: Part, room: number) =>
  slice(part, part.text.length - fitting(characters(part.text).toReversed(), room))
const characters = (text: string) => Array.from(graphemes.segment(text), (item) => item.segment)

/** The length of the first characters that fit `room` columns. */
function fitting(segments: readonly string[], room: number) {
  let used = 0
  let length = 0
  for (const character of segments) {
    used += stringWidth(character)
    if (used > room) break
    length += character.length
  }
  return length
}

const width = (part: Part) => stringWidth(part.text)
const slice = (part: Part, from: number, to?: number): Part => ({
  ...part,
  text: part.text.slice(from, to),
  marks: part.marks.slice(from, to),
})
const join = (a: Part, b: Part): Part => ({ ...a, text: a.text + b.text, marks: a.marks + b.marks })

function chunks(part: Part, plain: Style, match: Style): TextChunk[] {
  return Array.from(part.marks.matchAll(/\^+| +/g), (run) => ({
    __isChunk: true,
    text: part.text.slice(run.index, run.index + run[0].length),
    ...(run[0][0] === "^" ? match : plain),
  }))
}
