// A Vibeterm delivery starts its text with one or more `[vibeterm_metadata]` blocks, then a `---`
// rule, then what was sent. The TUI draws that head as a Vibeterm section, and a session named from
// its first prompt skips it.

// One block at the very start of a text, its closing tag on a line of its own.
export const LEADING_BLOCK = /^\[vibeterm_metadata\]\r?\n[\s\S]*?\r?\n\[\/vibeterm_metadata\](?=$|\r?\n)/

// The `[vibeterm_metadata]` blocks a text starts with, one or several in a row, apart from the
// rest. `head` is those blocks as written, `fields` the lines inside them with the tag lines
// dropped, and `body` what follows, without the blank lines and the one `---` rule a delivery
// puts between them. Undefined when the text does not start with a block.
export function splitVibetermHead(text: string) {
  const fields: string[] = []
  let at = 0
  while (true) {
    const block = LEADING_BLOCK.exec(text.slice(at))
    if (!block) break
    fields.push(...block[0].split(/\r?\n/).slice(1, -1))
    at += block[0].length
    const gap = /^(?:[ \t]*\r?\n)*(?=\[vibeterm_metadata\]\r?\n)/.exec(text.slice(at))
    if (!gap) break
    at += gap[0].length
  }
  if (!at) return
  const separator = /^(?:[ \t]*\r?\n)*(?:---[ \t]*(?:\r?\n|$))?(?:[ \t]*\r?\n)*/.exec(text.slice(at))
  return { head: text.slice(0, at), fields: fields.join("\n"), body: text.slice(at + (separator?.[0].length ?? 0)) }
}
