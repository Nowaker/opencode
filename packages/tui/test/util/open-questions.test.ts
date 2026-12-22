import { expect, test } from "bun:test"
import { shownOpenQuestions, splitOpenQuestions } from "../../src/util/open-questions"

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
  expect(splitOpenQuestions(`Done.\n\n${block}\n`)).toEqual({ body: "Done.", questions: list })
  expect(shownOpenQuestions(`Done.\n\n${block}`)).toBe(`Done.\n\nQuestions:\n${list}`)
  expect(shownOpenQuestions(block)).toBe(`Questions:\n${list}`)
})

test("numbers line up once there are ten", () => {
  const many = Array.from({ length: 10 }, (_, index) => `- qst_${index} T`).join("\n")
  const shown = splitOpenQuestions(`<!-- vibeterm-questions:begin -->\n${many}\n<!-- vibeterm-questions:end -->`).questions
  expect(shown?.split("\n")[0]).toBe(" 1. qst_0 T")
  expect(shown?.split("\n")[9]).toBe("10. qst_9 T")
})

test("anything else stays as written", () => {
  for (const text of ["Done.", `${block}\nmore`, block.replace("- qst_a Which port", "a line of prose")])
    expect(shownOpenQuestions(text)).toBe(text)
})
