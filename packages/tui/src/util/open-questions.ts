// Vibeterm ends a final answer with the questions the session is still waiting on, as a block the model reads back as
// part of its own answer:
//
//   <!-- vibeterm-questions:begin -->
//   - qst_a title
//   - qst_b
//     - Q2 title
//   <!-- vibeterm-questions:end -->
//
// The transcript shows it as a numbered list. Only a block that ends the text counts, and one with any other line in
// it is left as written.
const block = /\n*<!-- vibeterm-questions:begin -->\n([\s\S]*?)\n<!-- vibeterm-questions:end -->\s*$/

export function splitOpenQuestions(text: string): { readonly body: string; readonly questions?: string } {
  const found = block.exec(text)
  if (!found) return { body: text }
  const lines = found[1].split("\n")
  if (!lines.every((line) => /^- qst_\w+/.test(line) || /^ {2}- Q\d+ /.test(line))) return { body: text }
  const width = String(lines.filter((line) => line.startsWith("- ")).length).length
  let count = 0
  const questions = lines.map((line) =>
    line.startsWith("- ") ? `${String(++count).padStart(width)}. ${line.slice(2)}` : `${" ".repeat(width + 2)}${line.slice(4)}`,
  )
  return { body: text.slice(0, found.index), questions: questions.join("\n") }
}

/** The text as the transcript shows it, for copies and exports. */
export function shownOpenQuestions(text: string) {
  const { body, questions } = splitOpenQuestions(text)
  return questions === undefined ? text : [...(body.trim() ? [body] : []), `Questions:\n${questions}`].join("\n\n")
}
