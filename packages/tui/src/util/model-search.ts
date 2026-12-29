import * as fuzzysort from "fuzzysort"

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

type Field = {
  readonly text: string
  readonly folded: string
  /** For each position in `folded`, the character of `text` it comes from; absent where the two are the same. */
  readonly origins?: readonly { readonly start: number; readonly end: number }[]
  readonly prepared: Fuzzysort.Prepared
}

/** A model as a list searches it. Preparing one costs more than searching it, so a list prepares its models once. */
export type SearchedModel = {
  readonly name: Field
  readonly provider: Field
  readonly providerID: Field
  readonly modelID: Field
  /** `provider/model`, which a word with a slash in it is looked for in. */
  readonly id: Field
}

export function searchedModel(input: {
  providerID: string
  modelID: string
  provider: string
  name: string
}): SearchedModel {
  return {
    name: field(input.name),
    provider: field(input.provider),
    providerID: field(input.providerID),
    modelID: field(input.modelID),
    id: field(input.modelID ? `${input.providerID}/${input.modelID}` : ""),
  }
}

/** The words of a search. "5.6" and "5-6" are the same word, as names write versions one way and IDs the other. */
export function searchWords(query: string) {
  return query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => fold(word).text.toLowerCase())
    .filter(Boolean)
}

/**
 * The options whose model has every word in some field, best first: whole words, then word starts, then the inside
 * of a word, then letters scattered over a field. Equally good ones stay in the order given.
 */
export function searchModels<T extends { readonly model: SearchedModel }>(
  options: readonly T[],
  words: readonly string[],
) {
  return options
    .flatMap((option) => {
      const cost = searchCost(option.model, words)
      return cost === undefined ? [] : [{ option, cost }]
    })
    .sort((a, b) => a.cost - b.cost)
    .map((item) => item.option)
}

/**
 * Where to highlight what `words` found, in a text that shows `shown` fields at these offsets: the UTF-16 positions
 * of whole characters. Scattered letters count only for a word that no field has in one piece, shown or not.
 */
export function matchedPositions(
  model: SearchedModel,
  words: readonly string[],
  shown: readonly { field: Field; at: number }[],
) {
  return new Set(
    words.flatMap((word) => {
      const pieces = shown.flatMap((part) => {
        const found = piece(part.field, word)
        return found ? Array.from({ length: word.length }, (_, index) => found.at + index).flatMap(shownAt(part)) : []
      })
      if (pieces.length || searchedFields(model, word).some((item) => piece(item, word))) return pieces
      for (const part of shown) {
        // Read at once: the prepared field keeps the positions of its latest search only.
        const found = scattered(part.field, word)?.indexes
        if (found) return found.flatMap(shownAt(part))
      }
      return []
    }),
  )
}

const shownAt = (part: { field: Field; at: number }) => (index: number) => {
  const origin = part.field.origins?.[index]
  if (!origin) return [part.at + index]
  return Array.from({ length: origin.end - origin.start }, (_, offset) => part.at + origin.start + offset)
}

const WORD = 1
const START = 2
const INSIDE = 3
const SCATTERED = 4

function searchCost(model: SearchedModel, words: readonly string[]) {
  const query = words.join("-")
  if (query === model.name.folded || query === model.modelID.folded || query === model.id.folded) return 0
  const costs = words.map((word) => wordCost(model, word))
  if (!costs.every((cost) => cost !== undefined)) return
  // The worst word decides first, so no other word makes up for scattered letters.
  return Math.max(...costs) * 1000 + costs.reduce((sum, cost) => sum + cost, 0)
}

function wordCost(model: SearchedModel, word: string) {
  const fields = searchedFields(model, word)
  const pieces = fields.flatMap((item) => {
    const found = piece(item, word)
    // Equal finds in the model come before those in its provider.
    return found ? [found.kind * 2 + (item === model.provider || item === model.providerID ? 1 : 0)] : []
  })
  if (pieces.length) return Math.min(...pieces)
  if (fields.some((item) => scattered(item, word))) return SCATTERED * 2
}

function searchedFields(model: SearchedModel, word: string) {
  if (word.includes("/")) return [model.name, model.provider, model.id]
  return [model.name, model.modelID, model.provider, model.providerID]
}

/** The best place that has the whole word in one piece. */
function piece(item: Field, word: string) {
  if (!word) return undefined
  let best: { kind: number; at: number } | undefined
  for (let at = item.folded.indexOf(word); at !== -1; at = item.folded.indexOf(word, at + 1)) {
    const starts = !alphanumeric(item.folded[at - 1])
    const kind = !starts ? INSIDE : alphanumeric(item.folded[at + word.length]) ? START : WORD
    if (!best || kind < best.kind) best = { kind, at }
  }
  return best
}

function scattered(item: Field, word: string) {
  const found = fuzzysort.single(word, item.prepared)
  if (!found || !/[\ud800-\udbff]/.test(word)) return found
  // fuzzysort goes by UTF-16 units, so it can take the halves of one character from two others.
  const indexes = found.indexes
  const whole = indexes.every((at, index) => !/[\ud800-\udbff]/.test(word[index]) || indexes[index + 1] === at + 1)
  return whole ? found : null
}

const alphanumeric = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char)

function field(text: string): Field {
  const folded = fold(text)
  // Prepared with its capitals, which mark word starts for fuzzysort.
  return {
    text,
    folded: folded.text.toLowerCase(),
    origins: folded.origins,
    prepared: fuzzysort.prepare(folded.text),
  }
}

/**
 * The text as it is compared: one separator for all, and no accents, which fuzzysort drops too. That can change the
 * length, so text outside ASCII says where each position comes from.
 */
function fold(text: string): Pick<Field, "text" | "origins"> {
  if (/^[\x00-\x7f]*$/.test(text)) return { text: text.replace(/[\s._-]/g, "-") }
  const parts = Array.from(graphemes.segment(text), (part) => ({
    text: part.segment
      .replace(/\p{Script=Latin}+/gu, (letters) => letters.normalize("NFD"))
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[\s._-]/g, "-"),
    origin: { start: part.index, end: part.index + part.segment.length },
  }))
  return {
    text: parts.map((part) => part.text).join(""),
    origins: parts.flatMap((part) => Array.from({ length: part.text.length }, () => part.origin)),
  }
}
