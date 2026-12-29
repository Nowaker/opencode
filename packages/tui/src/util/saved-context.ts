// Vibeterm ends a compaction summary with a record of the session: its prompts, messages, commits and so on, between
// these lines (opencode-tools `_lib/compaction-ledger/text.ts`). The model needs it after the compaction; a person sees
// it as one line that opens. The stored summary, and what the model reads, keep it whole.
const BEGIN = "<!-- vibeterm-ledger:begin -->"
const END = "<!-- vibeterm-ledger:end -->"

/** The line that stands for it. */
export const SAVED_CONTEXT = "Saved context"

export function splitSavedContext(text: string): { readonly body: string; readonly context?: string } {
  const lines = text.split("\n")
  const begin = lines.findIndex((line) => line.trim() === BEGIN)
  // The last one: a session title in the record is written as it is, and may bring a marker of its own.
  const end = lines.findLastIndex((line, index) => index > begin && line.trim() === END)
  if (begin === -1 || end === -1) return { body: text }
  return {
    body: [lines.slice(0, begin).join("\n").trimEnd(), lines.slice(end + 1).join("\n").trim()].filter(Boolean).join("\n\n"),
    context: lines.slice(begin + 1, end).join("\n").trim(),
  }
}

/** A summary with everything open, as text. */
export function openSavedContext(text: string) {
  const { body, context } = splitSavedContext(text)
  return context ? [body.trim(), `▾ ${SAVED_CONTEXT}\n${context}`].filter(Boolean).join("\n\n") : text
}
