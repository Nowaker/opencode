import { StyledText, TextAttributes, type RGBA, type TextChunk, type TextRenderable } from "@opentui/core"
import { createMemo, createRenderEffect, type Accessor } from "solid-js"
import { useSync } from "../context/sync"
import { selectedForeground, useTheme, type Theme } from "../context/theme"
import { findContrast } from "../routes/session/find-contrast"
import type { DialogSelectRow } from "../ui/dialog-select"
import { contrast } from "../util/contrast"
import { matchedPositions, searchWords, type SearchedModel } from "../util/model-search"
import { differingSpans, join, leastWidth, shorten, slice, tellingSpans, width, type MarkedText, type Telling } from "../util/marked-text"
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

/** The search of a list of these models and how its lines are drawn, with the letters the search matched highlighted. */
export function createModelLines(query: Accessor<string>, listed: Accessor<readonly { model: SearchedModel }[]>) {
  const sync = useSync()
  const { theme } = useTheme()
  const words = createMemo(() => searchWords(query()), [], { equals: (a, b) => a.join(" ") === b.join(" ") })
  const matches = createMemo(() => ({
    plain: matchStyle(theme, "plain"),
    highlighted: matchStyle(theme, "highlighted"),
    dimmed: matchStyle(theme, "dimmed"),
  }))
  // Once for all lines: what a cut provider has to keep not to look like another one.
  const telling = createMemo(() => ({
    ids: tellingSpans(sync.data.provider.map((provider) => provider.id)),
    names: tellingSpans(sync.data.provider.map((provider) => provider.name)),
    twins: twinSpans(listed().map((item) => item.model)),
  }))
  return {
    words,
    draw: (line: ModelLine) => (row: DialogSelectRow) => {
      const parts = createMemo(() =>
        layoutModelLine(line, { words: words(), columns: row.columns, telling: telling() }),
      )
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

/** For the ID of each model whose provider has another one of the same name: what in its model ID tells them apart. */
function twinSpans(models: readonly SearchedModel[]): ReadonlyMap<string, Telling> {
  return new Map(
    Object.values(Object.groupBy(models, (model) => `${model.providerID.text}\n${model.name.text}`)).flatMap(
      (twins = []) => {
        if (twins.length === 1) return []
        const spans = differingSpans(twins.map((model) => model.modelID.text))
        return twins.flatMap((model) => {
          const span = spans.get(model.modelID.text)
          return span ? [[model.id.text, span] as const] : []
        })
      },
    ),
  )
}

const GAP = 2
// Fewer columns than these say nothing about an ID or a cut provider ID.
const MIN_ID = 12
const MIN_CUT = 6
// The share of its room a provider keeps beside a model too long for both.
const PROVIDER = 0.4
// A cut model keeps mostly its start, which has its family and version.
const MODEL = { share: 0.8 }

/**
 * The line's parts in `columns`. The provider is cut before the model, down to what still tells it from others. An ID
 * at the right edge has only the room the rest leaves it, and is left out if cut where the line names both already.
 * A model with the same name as another one of its provider always has its ID there, with room for what differs.
 */
function layoutModelLine(
  line: ModelLine,
  {
    words,
    columns,
    telling,
  }: {
    words: readonly string[]
    columns: number
    telling: Record<"ids" | "names" | "twins", ReadonlyMap<string, Telling>>
  },
): MarkedText[] {
  const model = line.model
  const part = (
    text: string,
    shown: Parameters<typeof matchedPositions>[2] = [],
    weak?: MarkedText["weak"],
  ): MarkedText => {
    if (!words.length || !shown.length) return { text, marks: " ".repeat(text.length), weak }
    const matched = matchedPositions(model, words, shown)
    return {
      text,
      marks: Array.from({ length: text.length }, (_, index) => (matched.has(index) ? "^" : " ")).join(""),
      weak,
    }
  }
  const id = (of: SearchedModel, weak?: MarkedText["weak"]) =>
    part(
      of.id.text,
      [
        { field: of.modelID, at: of.providerID.text.length + 1 },
        { field: of.providerID, at: 0 },
        { field: of.id, at: 0 },
      ],
      weak,
    )
  /** `provider/model` in `room` columns: the provider gives way first, down to `least` columns, then the model. */
  const shortenID = (whole: MarkedText, of: SearchedModel, room: number, least: number) => {
    if (width(whole) <= room) return whole
    const slash = of.providerID.text.length
    const name = slice(whole, slash + 1)
    const provider = Math.max(least, room - width(name) - 1)
    const cut = { ...MODEL, telling: telling.twins.get(of.id.text) }
    if (provider < 1) return shorten(name, room, cut)
    return join(
      shorten(slice(whole, 0, slash), least || provider >= MIN_CUT ? provider : 1, {
        telling: telling.ids.get(of.providerID.text),
      }),
      slice(whole, slash, slash + 1),
      shorten(name, room - provider - 1, cut),
    )
  }
  const text = typeof line.end === "string" ? part(line.end, [], "end") : undefined
  const whole = columns - (text ? width(text) + GAP : 0)
  const twin = line.label === "name" ? telling.twins.get(model.id.text) : undefined
  // A long difference leaves the names half of the line.
  const reserved = twin
    ? Math.min(Math.max(Math.min(MIN_ID, stringWidth(model.modelID.text)), leastWidth(model.modelID.text, twin)) + GAP, Math.floor(whole / 2))
    : 0
  const room = whole - reserved
  const note = line.note ? part(` ${line.note}`, [], "detail") : undefined

  const left = () => {
    if (line.label === "id") {
      const least = leastProvider(model.providerID.text, room)
      const noted = note && least + 1 + stringWidth(model.modelID.text) + width(note) <= room ? note : undefined
      return [shortenID(id(model), model, room - (noted ? width(noted) : 0), least), ...(noted ? [noted] : [])]
    }
    const name = part(model.name.text, [{ field: model.name, at: 0 }])
    const provider = line.provider ? part(model.provider.text, [{ field: model.provider, at: 0 }], "detail") : undefined
    const least = provider ? leastProvider(provider.text, room) + 1 : 0
    const noted = note && width(name) + least + width(note) <= room ? note : undefined
    const free = room - (noted ? width(noted) : 0)
    const named = provider
      ? shorten(provider, Math.max(free - width(name) - 1, least - 1), { telling: telling.names.get(provider.text) })
      : undefined
    return [
      shorten(name, free - (named ? width(named) + 1 : 0), MODEL),
      ...(named ? [part(" "), named] : []),
      ...(noted ? [noted] : []),
    ]
  }
  const parts = left()
  const used = parts.reduce((sum, item) => sum + width(item), 0)
  const spare = whole - used - GAP
  const trailing = () => {
    const of = twin ? model : line.end
    if (!of || typeof of === "string") return
    const full = id(of, "end")
    if (width(full) <= spare) return full
    if (!twin && (line.provider || spare < MIN_ID)) return
    // A heading names the provider of the line's own model, but not that of another one.
    return shortenID(full, of, spare, of === model ? 0 : leastProvider(of.providerID.text, spare))
  }
  const shown = trailing()
  if (!shown && !text) return parts
  const end = [...(shown ? [shown] : []), ...(shown && text ? [part(" ".repeat(GAP))] : []), ...(text ? [text] : [])]
  const taken = end.reduce((sum, item) => sum + width(item), used)
  return [...parts, part(" ".repeat(Math.max(0, columns - taken))), ...end]
}

const leastProvider = (provider: string, room: number) => Math.min(stringWidth(provider), Math.ceil(room * PROVIDER))

function chunks(part: MarkedText, plain: Style, match: Style): TextChunk[] {
  return Array.from(part.marks.matchAll(/\^+| +/g), (run) => ({
    __isChunk: true,
    text: part.text.slice(run.index, run.index + run[0].length),
    ...(run[0][0] === "^" ? match : plain),
  }))
}
