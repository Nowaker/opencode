// Vibeterm appends a record ledger to compaction summaries between these markers, each on its own line
// (opencode-tools `_lib/compaction-ledger/text.ts`). The transcript shows it as one line that expands;
// the stored summary, and what the model reads, keep it whole.
export const LEDGER_BEGIN = "<!-- vibeterm-ledger:begin -->"
export const LEDGER_END = "<!-- vibeterm-ledger:end -->"

export type Ledger = {
  /** The summary without the ledger: the text before it and any after it. */
  narrative: string
  /** The ledger between its markers. */
  body: string
  /** Its `### ` entries: prompts, interactions, inbound messages, titles and commits. */
  records: number
}

export function splitLedger(text: string): Ledger | undefined {
  const lines = text.split("\n")
  const begin = lines.findIndex((line) => line.trim() === LEDGER_BEGIN)
  if (begin === -1) return
  const found = lines.findIndex((line, index) => index > begin && line.trim() === LEDGER_END)
  const end = found === -1 ? lines.length : found
  const ledger = lines.slice(begin + 1, end)
  return {
    narrative: [...lines.slice(0, begin), ...lines.slice(end + 1)].join("\n").trim(),
    body: ledger.join("\n").trim(),
    records: ledger.filter((line) => line.startsWith("### ")).length,
  }
}
