import { stringWidth } from "./tool-input"

/** A stretch of a line. `marks` is as long as `text`, with a "^" under every matched letter. */
export type MarkedText = { readonly text: string; readonly marks: string; readonly weak?: "detail" | "end" }

type Span = { readonly start: number; readonly end: number }

/** What of a text tells it from others, and the `least` of it that still does where all of it does not fit. */
export type Telling = Span & { readonly least?: Span }

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const ELLIPSIS: MarkedText = { text: "…", marks: " " }
// Fewer columns of its start do not say what a cut text is.
const MIN_START = 3

export const width = (part: MarkedText) => stringWidth(part.text)

export const slice = (part: MarkedText, from: number, to?: number): MarkedText => ({
  ...part,
  text: part.text.slice(from, to),
  marks: part.marks.slice(from, to),
})

export const join = (first: MarkedText, ...rest: MarkedText[]): MarkedText => ({
  ...first,
  text: first.text + rest.map((part) => part.text).join(""),
  marks: first.marks + rest.map((part) => part.marks).join(""),
})

/**
 * What tells each text from those that start with the same word, for `shorten` to keep: the words the fewest of them
 * have, up to the last such word. A text that starts like no other needs none, as its start is always kept.
 */
export function tellingSpans(texts: readonly string[]): ReadonlyMap<string, Span> {
  const split = [...new Set(texts)].map((text) => ({
    text,
    words: Array.from(text.matchAll(/[\p{L}\p{N}]+/gu), (word) => ({
      text: word[0].toLowerCase(),
      start: word.index,
      end: word.index + word[0].length,
    })),
  }))
  return new Map(
    Object.values(Object.groupBy(split, (item) => item.words[0]?.text ?? "")).flatMap((family = []) => {
      if (family.length === 1) return []
      const uses = new Map<string, number>()
      for (const item of family)
        for (const word of new Set(item.words.map((word) => word.text))) uses.set(word, (uses.get(word) ?? 0) + 1)
      return family.flatMap(({ text, words }) => {
        const rest = words.slice(1)
        if (!rest.length) return []
        const fewest = Math.min(...rest.map((word) => uses.get(word.text) ?? 0))
        const telling = rest.filter((word) => uses.get(word.text) === fewest)
        return [[text, { start: telling[0].start, end: telling[telling.length - 1].end }] as const]
      })
    }),
  )
}

// A version stays whole: the "6" of "5.6" alone reads as another one.
const WORD_BEFORE = /(?:\d+[.-](?=\d{1,2}(?!\d)))?[\p{L}\p{N}]+[^\p{L}\p{N}]*$/u

/** Where these texts differ, for `shorten` to keep: from the word the first difference is in or behind to the last one. */
export function differingSpans(texts: readonly string[]): ReadonlyMap<string, Telling> {
  const shortest = Math.min(...texts.map((text) => text.length))
  const common = (at: (text: string, index: number) => string, most: number) => {
    const index = Array.from({ length: most }, (_, index) => index).find((index) =>
      texts.some((text) => at(text, index) !== at(texts[0], index)),
    )
    return index ?? most
  }
  const before = common((text, index) => text[index], shortest)
  const behind = common((text, index) => text[text.length - 1 - index], shortest - before)
  return new Map(
    texts.map((text) => {
      const last = text.length - behind
      return [
        text,
        {
          start: before - (text.slice(0, before).match(WORD_BEFORE)?.[0].length ?? 0),
          end: last + (text.slice(last).match(/^[^\p{L}\p{N}]*[\p{L}\p{N}]+/u)?.[0].length ?? 0),
          least: ownPiece(
            text,
            texts.filter((other) => other !== text),
          ),
        },
      ] as const
    }),
  )
}

/** The shortest piece of the text that no other has. One that is a part of another has none, but then the other does. */
function ownPiece(text: string, others: readonly string[]): Span | undefined {
  const bounds = [...Array.from(graphemes.segment(text), (item) => item.index), text.length]
  for (let size = 1; size < bounds.length; size++)
    for (let index = 0; index + size < bounds.length; index++) {
      const piece = { start: bounds[index], end: bounds[index + size] }
      if (!others.some((other) => other.includes(text.slice(piece.start, piece.end)))) return piece
    }
}

/** The columns `shorten` needs to keep this span of the text. */
export const leastWidth = (text: string, telling: Span) =>
  Math.min(
    stringWidth(text),
    MIN_START + 1 + stringWidth(text.slice(telling.start, telling.end)) + (telling.end < text.length ? 1 : 0),
  )

/**
 * The text in `room` columns: its start always, then what tells it from others, then the matched letters as far as
 * they fit. Where one cut keeps all of them, `share` is how much of the room the start gets.
 */
export function shorten(
  part: MarkedText,
  room: number,
  { telling, share = 0.5 }: { telling?: Telling; share?: number } = {},
): MarkedText {
  if (width(part) <= room) return part
  if (room < 1) return slice(part, 0, 0)
  const first = head(part, Math.ceil((room - 1) * share))
  const last = tail(part, room - 1 - Math.ceil((room - 1) * share))
  const once = join(first, ELLIPSIS, last)
  const matches = Array.from(part.marks.matchAll(/\^+/g), (run) => ({
    start: run.index,
    end: run.index + run[0].length,
  }))
  const tellings = telling ? [[telling], ...(telling.least ? [[telling.least]] : [])] : [[]]
  for (const spans of tellings.flatMap((always) => [
    [...always, ...matches],
    [...always, ...matches.slice(0, 1)],
    always,
  ])) {
    if (spans.every((span) => span.end <= first.text.length || span.start >= part.text.length - last.text.length))
      return once
    const kept = keep(part, merge(spans), room)
    if (kept) return kept
  }
  return once
}

/** The start of the text and these spans, with as much of the rest as fits; nothing if they do not fit. */
function keep(part: MarkedText, spans: readonly Span[], room: number) {
  const inner = spans.map((span) => slice(part, span.start, span.end)).reduce((all, span) => join(all, ELLIPSIS, span))
  const before = slice(part, 0, spans[0].start)
  const behind = slice(part, spans[spans.length - 1].end)
  const free = room - width(inner)
  const least = Math.min(1, width(behind))
  if (width(before) <= free - least) return join(before, inner, end(behind, free - width(before)))
  const start = free - 1 - least
  if (start < MIN_START) return
  return join(head(before, start), ELLIPSIS, inner, end(behind, least))
}

const end = (part: MarkedText, room: number) =>
  width(part) <= room ? part : join(ELLIPSIS, tail(part, Math.max(0, room - 1)))

/** In order, with those that touch or overlap as one. */
const merge = (spans: readonly Span[]) =>
  spans
    .toSorted((a, b) => a.start - b.start)
    .reduce<Span[]>((merged, span) => {
      const last = merged[merged.length - 1]
      // A gap of one character takes the column its ellipsis would.
      const joins = last && span.start <= last.end + 1
      if (joins) merged.pop()
      merged.push(joins ? { start: last.start, end: Math.max(last.end, span.end) } : span)
      return merged
    }, [])

const head = (part: MarkedText, room: number) => slice(part, 0, fitting(characters(part.text), room))
const tail = (part: MarkedText, room: number) =>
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
