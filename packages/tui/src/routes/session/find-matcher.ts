export type FindQuery = {
  readonly text: string
  readonly regex: boolean
  readonly caseSensitive: boolean
  readonly wholeWord: boolean
}

export type FindRange = { readonly start: number; readonly end: number }
export type FindMatch = FindRange & { readonly id: string }
export type FindResult =
  | { readonly kind: "ok"; readonly matches: readonly FindMatch[]; readonly limited: boolean }
  | { readonly kind: "invalid-pattern"; readonly reason: string }

/** The message a query names by its full ID. */
export function namedMessageID(query: FindQuery) {
  return !query.regex && /^msg_[0-9A-Za-z]{26}$/.test(query.text) ? query.text : undefined
}

const word = String.raw`[\p{Letter}\p{Number}\p{Mark}\p{Connector_Punctuation}]`

export function searchRecords(
  query: FindQuery,
  records: readonly { readonly id: string; readonly text: string }[],
  maxMatches: number,
): FindResult {
  const matches: FindMatch[] = []
  if (!query.text) return { kind: "ok", matches, limited: false }

  const source = query.regex ? query.text : query.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const flags = `gu${query.caseSensitive ? "" : "i"}${query.regex ? "m" : ""}`
  let pattern: RegExp
  try {
    // Validate the unwrapped regex first, so the wrapper cannot repair unmatched parentheses.
    const regex = new RegExp(source, flags)
    pattern = query.wholeWord ? new RegExp(`(?<!${word})(?:${regex.source})(?!${word})`, flags) : regex
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { kind: "invalid-pattern", reason: error.message }
  }

  for (const record of records) {
    // In Unicode mode matchAll advances past an empty match by one whole code point.
    for (const match of record.text.matchAll(pattern)) {
      if (!match[0].length) continue
      if (matches.length >= maxMatches) return { kind: "ok", matches, limited: true }
      matches.push({ id: record.id, start: match.index, end: match.index + match[0].length })
    }
  }
  return { kind: "ok", matches, limited: false }
}
