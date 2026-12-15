import { expect, setDefaultTimeout, test } from "bun:test"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(30_000)

const ENTER = "\r"
const config = { prompt: { paste_mode: "dialog" as const } }

async function paste(rig: PromptRig, text: string) {
  await rig.press(`\x1b[200~${text}\x1b[201~`)
  await wait(() => rig.frame().includes("enter paste"))
}

async function closed(rig: PromptRig) {
  await wait(() => !rig.frame().includes("enter paste"))
}

function row(rig: PromptRig, label: string) {
  const line = rig.frame().split("\n").find((value) => value.includes(label))
  if (!line) throw new Error(`"${label}" is not on screen:\n${rig.frame()}`)
  return line
}

test("each option shows its key under an explanation line, and the key toggles it", async () => {
  await withPrompt(
    async (rig) => {
      await paste(rig, "  one  \n  two")
      expect(rig.frame()).toContain("a key toggles its [x]")
      expect(row(rig, "insert inline")).toMatch(/\[ \] insert inline\s+i/)
      expect(row(rig, "trim whitespace")).toMatch(/\[ \] trim whitespace\s+space/)
      expect(row(rig, "quote with >")).toMatch(/quote with >\s+>\/\./)
      expect(rig.frame()).not.toContain("space toggle")
      await rig.press(" ")
      expect(row(rig, "trim whitespace")).toContain("[x] trim whitespace")
      await rig.press("r")
      expect(row(rig, "remove indents")).toContain("[x] remove indents")
      await rig.press(".")
      expect(row(rig, "quote with >")).toContain("[x] quote with >")
      await rig.press("i")
      expect(row(rig, "insert inline")).toContain("[x] insert inline")
      await rig.press(ENTER)
      await closed(rig)
      expect(rig.text()).toBe("> one\n> two")
    },
    { config },
  )
})

test("> toggles the quote like .", async () => {
  await withPrompt(
    async (rig) => {
      await paste(rig, "x")
      await rig.press(">")
      expect(row(rig, "quote with >")).toContain("[x] quote with >")
      await rig.press(">")
      expect(row(rig, "quote with >")).toContain("[ ] quote with >")
    },
    { config },
  )
})

// Any other key ends a run of backticks, so each run below starts fresh however long a press takes.
test("one backtick is inline code, three a code block, and one more goes back to inline code", async () => {
  await withPrompt(
    async (rig) => {
      const code = () => row(rig, "wrap with `  ")
      const fence = () => row(rig, "wrap with ```")
      await paste(rig, "x")
      await rig.press("`")
      expect(code()).toContain("[x] wrap with `")
      await rig.press("i")
      await rig.press("```")
      expect(fence()).toContain("[x] wrap with ```")
      expect(code()).toContain("[ ] wrap with `")
      await rig.press("`")
      expect(code()).toContain("[x] wrap with `")
      expect(fence()).toContain("[ ] wrap with ```")
      await rig.press("e")
      await rig.press("```")
      expect(fence()).toContain("[x] wrap with ```")
      await rig.press(ENTER)
      await closed(rig)
      expect(rig.text()).toBe("```\nx\n```")
    },
    { config },
  )
})

test("letters type in the editor once it has focus", async () => {
  await withPrompt(
    async (rig) => {
      await paste(rig, "x")
      await rig.press("\t")
      await rig.press("i")
      expect(row(rig, "insert inline")).toContain("[ ] insert inline")
      expect(rig.frame()).toMatch(/┃\s+(xi|ix)/)
    },
    { config },
  )
})
