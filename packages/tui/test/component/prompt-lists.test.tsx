import { expect, setDefaultTimeout, test } from "bun:test"
import { withPrompt } from "../fixture/prompt-app"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(30_000)

const NEWLINE = "\x1b\r" // alt+return, one of input_newline's keys
const TAB = "\t"
const SHIFT_TAB = "\x1b[Z"
const SHIFT_UP = "\x1b[1;2A"
const BACKSPACE = "\x7f"

async function type(rig: { press(bytes: string): Promise<void> }, text: string) {
  for (const char of text) await rig.press(char)
}

test("a newline continues the list and one backspace takes the marker it added", async () => {
  await withPrompt(async (rig) => {
    await type(rig, "1. bla")
    await rig.press(NEWLINE)
    expect(rig.text()).toBe("1. bla\n2. ")
    await type(rig, "ble")
    await rig.press(NEWLINE)
    expect(rig.text()).toBe("1. bla\n2. ble\n3. ")
    await rig.press(BACKSPACE)
    expect(rig.text()).toBe("1. bla\n2. ble\n")
    await type(rig, "- ")
    await rig.press(BACKSPACE)
    expect(rig.text()).toBe("1. bla\n2. ble\n-")
  })
})

test("tab nests an empty item, shift+tab brings it back with its number, content and all", async () => {
  await withPrompt(async (rig) => {
    await type(rig, "1. one")
    await rig.press(NEWLINE)
    await rig.press(TAB)
    expect(rig.text()).toBe("1. one\n  1. ")
    await rig.press(BACKSPACE)
    expect(rig.text()).toBe("1. one\n  ")
    await type(rig, "1. two")
    await rig.press(SHIFT_TAB)
    expect(rig.text()).toBe("1. one\n2. two")
  })
})

test("tab and shift+tab indent and unindent the selected lines", async () => {
  await withPrompt(async (rig) => {
    await type(rig, "line a")
    await rig.press(NEWLINE)
    await type(rig, "line b")
    await rig.press(SHIFT_UP)
    await rig.press(TAB)
    expect(rig.text()).toBe("  line a\n  line b")
    await rig.press(TAB)
    expect(rig.text()).toBe("    line a\n    line b")
    await rig.press(SHIFT_TAB)
    expect(rig.text()).toBe("  line a\n  line b")
  })
})

test("away from a list or an indent, tab leaves the text alone and cycles the agent", async () => {
  await withPrompt(async (rig) => {
    await type(rig, "1. has text")
    const before = await rig.settle()
    await rig.press(TAB)
    expect(rig.text()).toBe("1. has text")
    expect(await rig.settle()).not.toBe(before)
  })
})

test("with prompt.lists off, a newline is plain and tab does not indent", async () => {
  await withPrompt(
    async (rig) => {
      await type(rig, "1. bla")
      await rig.press(NEWLINE)
      expect(rig.text()).toBe("1. bla\n")
      await type(rig, "- ")
      await rig.press(TAB)
      expect(rig.text()).toBe("1. bla\n- ")
    },
    { config: { prompt: { lists: false } } },
  )
})

test("prompt.indent_width sets how far tab indents", async () => {
  await withPrompt(
    async (rig) => {
      await type(rig, "- a")
      await rig.press(NEWLINE)
      await rig.press(TAB)
      expect(rig.text()).toBe("- a\n    - ")
    },
    { config: { prompt: { indent_width: 4 } } },
  )
})
