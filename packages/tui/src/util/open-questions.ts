import stripAnsi from "strip-ansi"
import { stringWidth } from "./tool-input"

// Vibeterm ends a final answer with the questions the session is still waiting on, as a block the model reads back as
// part of its own answer:
//
//   <!-- vibeterm-questions:begin -->
//   - qst_a title
//   - qst_b
//     - Q2 title
//   <!-- vibeterm-questions:end -->
//
// The transcript shows it as a numbered list. Only a block that ends the text counts, so one quoted before it stays as
// written, as does one with any line of another shape. `parseQuestionList` in opencode-tools
// `_lib/vibeterm-questions/open-list.ts` reads the same blocks and must accept the same ones.
const BEGIN = "<!-- vibeterm-questions:begin -->\n"
const END = "\n<!-- vibeterm-questions:end -->"

export type OpenQuestionLine = {
  /** The numbering or indent in front of `text`. */
  readonly lead: string
  readonly text: string
  readonly request: string
  /** The question this line stands for, from 1. Undefined on the ID line of a request that asked several. */
  readonly number?: number
}

function closingLines(text: string) {
  const trimmed = text.trimEnd()
  // A title can end with the begin marker too, so only one that starts its line opens the list.
  const start = trimmed.lastIndexOf(`\n${BEGIN}`) + 1
  if (!trimmed.endsWith(END) || !trimmed.startsWith(BEGIN, start)) return
  let body = start
  while (text[body - 1] === "\n") body--
  return { body: text.slice(0, body), lines: trimmed.slice(start + BEGIN.length, -END.length).split("\n") }
}

export function splitOpenQuestions(text: string): { readonly body: string; readonly questions?: readonly OpenQuestionLine[] } {
  const block = closingLines(text)
  if (!block) return { body: text }
  // A request that asked one question has its title on its own line; only one that asked several has numbered lines.
  let numbered = false
  for (const line of block.lines) {
    const request = /^- qst_\w+(?: (.*))?$/.exec(line)
    if (request) numbered = /^ ?(?:\((?:subagent: )?ses_\w+\))?$/.test(request[1] ?? "")
    else if (!numbered || !/^ {2}- Q\d+ /.test(line)) return { body: text }
  }
  const width = String(block.lines.filter((line) => line.startsWith("- ")).length).length
  let count = 0
  let request = ""
  const questions = block.lines.map((line, index): OpenQuestionLine => {
    if (!line.startsWith("- ")) {
      const text = line.slice(4)
      return { lead: " ".repeat(width + 2), text, request, number: Number(/^Q(\d+)/.exec(text)![1]) }
    }
    request = /^qst_\w+/.exec(line.slice(2))![0]
    return {
      lead: `${String(++count).padStart(width)}. `,
      text: line.slice(2),
      request,
      ...(block.lines[index + 1]?.startsWith("  - ") ? {} : { number: 1 }),
    }
  })
  return { body: block.body, questions }
}

/** The text as the transcript shows it, for copies and exports. */
export function shownOpenQuestions(text: string) {
  const { body, questions } = splitOpenQuestions(text)
  if (!questions) return text
  const list = questions.map((line) => line.lead + line.text).join("\n")
  return [...(body.trim() ? [body] : []), `Questions:\n${list}`].join("\n\n")
}

const MARK_CELLS = 6
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** A plugin's mark as the list draws it: one short line without control or direction characters. */
export function cleanQuestionMark(mark: string | undefined) {
  if (!mark) return ""
  // The zero-width joiner stays: it holds composed emoji together.
  // The emoji selector goes behind a narrow symbol such as ↩ or ☑: under tmux OpenTUI counts the pair as one column and
  // tmux draws two, so the next cell would erase it. Without it both count one.
  const line = stripAnsi(mark)
    .replace(/[\s\p{Cc}]+/gu, " ")
    .replace(/(?!\u200d)[\p{Cf}\p{Cs}]/gu, "")
    .replace(/(?<=[\u0000-\uffff])\ufe0f/gu, "")
    .trim()
  let cells = 0
  let shown = ""
  for (const { segment } of graphemes.segment(line)) {
    cells += stringWidth(segment)
    if (cells > MARK_CELLS) break
    shown += segment
  }
  return shown.trimEnd()
}
