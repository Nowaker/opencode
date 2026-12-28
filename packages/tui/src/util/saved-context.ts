// Vibeterm ends a compaction summary with a record of the session: its prompts, messages, commits and so on, between
// these lines (opencode-tools `_lib/compaction-ledger/text.ts`). The model needs it after the compaction; a person sees
// it as one line that opens. The stored summary, and what the model reads, keep it whole.
const BEGIN = "<!-- vibeterm-ledger:begin -->"
const END = "<!-- vibeterm-ledger:end -->"

export type SavedContext = {
  /** The line that stands for it. */
  readonly label: string
  readonly text: string
}

export function splitSavedContext(text: string): { readonly body: string; readonly context?: SavedContext } {
  const lines = text.split("\n")
  const begin = lines.findIndex((line) => line.trim() === BEGIN)
  if (begin === -1) return { body: text }
  // While the summary is still being written the end is missing.
  const end = lines.findIndex((line, index) => index > begin && line.trim() === END)
  const context = lines.slice(begin + 1, end === -1 ? lines.length : end)
  const after = end === -1 ? [] : lines.slice(end + 1)
  const records = context.filter((line) => line.startsWith("### ")).length
  return {
    body: [lines.slice(0, begin).join("\n").trimEnd(), after.join("\n").trim()].filter(Boolean).join("\n\n"),
    context: { label: `Saved context · ${records} ${records === 1 ? "record" : "records"}`, text: context.join("\n").trim() },
  }
}

/** A summary with everything open, as text. */
export function openSavedContext(text: string) {
  const { body, context } = splitSavedContext(text)
  return context ? [body.trim(), `▾ ${context.label}\n${context.text}`].filter(Boolean).join("\n\n") : text
}
