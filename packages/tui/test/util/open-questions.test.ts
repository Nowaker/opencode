import { expect, test } from "bun:test"
import { cleanQuestionMark, shownOpenQuestions, splitOpenQuestions } from "../../src/util/open-questions"

const split = (text: string) => {
  const found = splitOpenQuestions(text)
  return { body: found.body, questions: found.questions?.map((line) => line.lead + line.text).join("\n") }
}

const block = [
  "<!-- vibeterm-questions:begin -->",
  "- qst_a Which port",
  "- qst_b",
  "  - Q1 Scope",
  "  - Q3 Name",
  "- qst_c Shown here (ses_other)",
  "<!-- vibeterm-questions:end -->",
].join("\n")
const list = "1. qst_a Which port\n2. qst_b\n   Q1 Scope\n   Q3 Name\n3. qst_c Shown here (ses_other)"

test("a block that ends the answer becomes a numbered list", () => {
  expect(split(`Done.\n\n${block}\n`)).toEqual({ body: "Done.", questions: list })
  expect(shownOpenQuestions(`Done.\n\n${block}`)).toBe(`Done.\n\nQuestions:\n${list}`)
  expect(shownOpenQuestions(block)).toBe(`Questions:\n${list}`)
})

test("numbers line up once there are ten", () => {
  const many = Array.from({ length: 10 }, (_, index) => `- qst_${index} T`).join("\n")
  const shown = split(
    `<!-- vibeterm-questions:begin -->\n${many}\n<!-- vibeterm-questions:end -->`,
  ).questions
  expect(shown?.split("\n")[0]).toBe(" 1. qst_0 T")
  expect(shown?.split("\n")[9]).toBe("10. qst_9 T")
})

test("an indexed list entry keeps the drawn reference and looks up the matching question state", () => {
  const text = block.replace("- qst_a Which port", "- qst_a#2 Which port")
  expect(splitOpenQuestions(text).questions?.[0]).toEqual({
    lead: "1. ", text: "qst_a#2 Which port", request: "qst_a", number: 2,
  })
  expect(shownOpenQuestions(text)).toContain("1. qst_a#2 Which port")
})

test("anything else stays as written", () => {
  const lines = (...items: string[]) =>
    ["<!-- vibeterm-questions:begin -->", ...items, "<!-- vibeterm-questions:end -->"].join("\n")
  for (const text of [
    "Done.",
    `${block}\nmore`,
    `Quoted: ${block}`,
    block.replace("- qst_a Which port", "a line of prose"),
    lines(),
    lines("  - Q1 Scope"),
    lines("- qst_a Port", "  - Q1 Scope"),
    lines("- qst_a<anything> prose"),
  ])
    expect(shownOpenQuestions(text)).toBe(text)
})

test("a request someone else asked can still have several questions", () => {
  const text = block.replace("- qst_b\n", "- qst_b (subagent: ses_child)\n")
  expect(split(text).questions).toContain("2. qst_b (subagent: ses_child)\n   Q1 Scope")
})

test("a title that ends with the begin marker does not hide the list", () => {
  const marked = block
    .replace("Which port", "Drop <!-- vibeterm-questions:begin -->")
    .replace(/\n- qst_b[^]*(?=\n<!-- vibeterm-questions:end)/, "")
  expect(split(`Done.\n\n${marked}`)).toEqual({
    body: "Done.",
    questions: "1. qst_a Drop <!-- vibeterm-questions:begin -->",
  })
})

test("only the last block is the list, whatever block comes before it", () => {
  expect(split(`${block}\n\n${block}`)).toEqual({ body: block, questions: list })
  const quoted = `Earlier I listed:\n${block}\nand now:`
  expect(split(`${quoted}\n\n${block}`)).toEqual({ body: quoted, questions: list })
})

test("each line says which question of which request it is", () => {
  const several = block.replace("- qst_b\n", "- qst_b (subagent: ses_child)\n")
  expect(splitOpenQuestions(several).questions?.map((line) => [line.lead, line.request, line.number])).toEqual([
    ["1. ", "qst_a", 1],
    ["2. ", "qst_b", undefined],
    ["   ", "qst_b", 1],
    ["   ", "qst_b", 3],
    ["3. ", "qst_c", 1],
  ])
  const untitled = splitOpenQuestions("<!-- vibeterm-questions:begin -->\n- qst_a\n<!-- vibeterm-questions:end -->")
  expect(untitled.questions).toEqual([{ lead: "1. ", text: "qst_a", request: "qst_a", number: 1 }])
})

test("a mark is one short line of plain text, and nothing without one", () => {
  expect(["✅", "↩️", "🗑️", "☑️", "❓ ✏️"].map(cleanQuestionMark)).toEqual(["✅", "↩️", "🗑️", "☑️", "❓ ✏️"])
  expect(cleanQuestionMark("\x1b[31m✅\x1b[0m\n\u202eno\x07")).toBe("✅ no")
  expect(cleanQuestionMark("✅".repeat(20))).toBe("✅✅✅")
  expect(cleanQuestionMark("12345🗑️")).toBe("12345")
  expect([undefined, "", " \n "].map(cleanQuestionMark)).toEqual(["", "", ""])
})
