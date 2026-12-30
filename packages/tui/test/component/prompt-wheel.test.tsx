import { expect, setDefaultTimeout, test } from "bun:test"
import { MouseButtons } from "@opentui/core/testing"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

const lines = Array.from({ length: 200 }, (_, index) => `draft line ${String(index + 1).padStart(3, "0")}`).join("\n")
const words = Array.from({ length: 500 }, (_, index) => `w${String(index + 1).padStart(4, "0")}`).join(" ")
const sizes = { width: 100, height: 24, config: { prompt: { max_height: "50%" } } } as const

function place(rig: PromptRig, text: string, offset: number, correlationId = "wheel") {
  const placed = rig.api.prompt.replace({ ...rig.api.prompt.snapshot(), correlationId, text, caret: { offset } })
  expect(placed.status).toBe("accepted")
}

async function rowOf(rig: PromptRig, text: string) {
  const rows = (await rig.settle()).split("\n")
  const y = rows.findIndex((row) => row.includes(text))
  expect(y, rows.join("\n")).toBeGreaterThan(-1)
  return { y, x: rows[y].indexOf(text) }
}

const marks = (frame: string) => frame.match(/w\d{4}|line \d{3}/g) ?? []

/*
 * 2026-12-14: "there is no scroll up/down to see the prompt." The prompt was one long paragraph, which OpenTUI's wheel
 * never scrolled; over many lines it took the caret along, and the next letter landed in the middle of the text.
 */
for (const [name, draft, first, last] of [
  ["one long paragraph", words, "w0001", "w0500"],
  ["many lines", lines, "line 001", "line 200"],
  ["a paragraph between lines", `line 001\n${words}\n\nline 200`, "line 001", "line 200"],
] as const) {
  test(`the wheel scrolls ${name} by a row a turn and leaves the caret where it was`, async () => {
    await withPrompt(async (rig) => {
      place(rig, draft, draft.length)
      const { y } = await rowOf(rig, last)
      const before = marks(rig.frame())
      expect(rig.cursor().visible).toBe(true)

      await rig.scroll(10, y - 2, "up")
      const once = marks(await rig.settle())
      expect(once).not.toEqual(before)
      expect(once).toContain(before[0]!)
      for (let step = 0; step < 4; step++) await rig.scroll(10, y - 2, "up")
      expect(await rig.settle()).not.toContain(last)
      expect(rig.api.prompt.read().caret).toEqual({ offset: draft.length })
      expect(rig.cursor().visible).toBe(false)

      await rig.press("Z")
      expect(rig.text()).toBe(`${draft}Z`)
      expect(await rig.settle()).toContain(`${last}Z`)
      expect(rig.cursor().visible).toBe(true)

      for (let step = 0; step < 220; step++) await rig.scroll(10, y - 2, "up", false)
      expect(await rig.settle()).toContain(first)
      for (let step = 0; step < 220; step++) await rig.scroll(10, y - 2, "down", false)
      expect(await rig.settle()).toContain(`${last}Z`)
      // Back where it was, the caret shows again without a key.
      expect(rig.cursor().visible).toBe(true)
      expect(rig.api.prompt.read().caret).toEqual({ offset: draft.length + 1 })
    }, sizes)
  })
}

test("a resize while the wheel holds the view brings the caret back into it", async () => {
  await withPrompt(async (rig) => {
    place(rig, words, words.length)
    const { y } = await rowOf(rig, "w0500")
    for (let step = 0; step < 6; step++) await rig.scroll(10, y - 2, "up")
    expect(await rig.settle()).not.toContain("w0500")
    rig.renderer.resize(70, 24)
    expect(await rig.settle()).toContain("w0500")
    expect(rig.cursor().visible).toBe(true)
    expect(rig.api.prompt.read().caret).toEqual({ offset: words.length })
  }, sizes)
})

test("the wheel scrolls a prompt of one or two rows", async () => {
  for (const height of [12, 13])
    await withPrompt(
      async (rig) => {
        place(rig, words, words.length, `rows-${height}`)
        const { y } = await rowOf(rig, "w0500")
        const seen = [marks(await rig.settle())[0]!]
        for (let step = 0; step < 6; step++) {
          await rig.scroll(10, y, "up")
          seen.push(marks(await rig.settle())[0]!)
        }
        // Every turn goes on by one row.
        expect(new Set(seen).size).toBe(7)
        expect(seen.toSorted().toReversed()).toEqual(seen)
        await rig.press("Z")
        expect(rig.text()).toBe(`${words}Z`)
      },
      { ...sizes, height },
    )
})

test("the wheel over a prompt with nothing to scroll leaves its cursor shown", async () => {
  await withPrompt(async (rig) => {
    place(rig, "abc", 3)
    const { y } = await rowOf(rig, "abc")
    const shown = rig.cursor()
    expect(shown.visible).toBe(true)
    await rig.scroll(10, y, "up")
    await rig.scroll(10, y, "down")
    await rig.settle()
    expect(rig.cursor()).toEqual(shown)
    expect(rig.api.prompt.read().caret).toEqual({ offset: 3 })
  }, sizes)
})

test("a click after the wheel puts the caret where it was clicked", async () => {
  await withPrompt(async (rig) => {
    place(rig, words, words.length)
    const { y } = await rowOf(rig, "w0500")
    for (let step = 0; step < 6; step++) await rig.scroll(10, y - 2, "up")
    const target = marks(await rig.settle())[20]
    const at = await rowOf(rig, target)
    await rig.click(at.x, at.y)
    await rig.press("Z")
    expect(rig.text()).toBe(words.replace(target, `Z${target}`))
  }, sizes)
})

for (const [name, button] of [["middle", MouseButtons.MIDDLE], ["right", MouseButtons.RIGHT]] as const) {
  test(`a ${name} click after the wheel leaves the caret where it was`, async () => {
    await withPrompt(async (rig) => {
      place(rig, words, words.length)
      const { y } = await rowOf(rig, "w0500")
      for (let step = 0; step < 6; step++) await rig.scroll(10, y - 2, "up")
      expect(await rig.settle()).not.toContain("w0500")
      await rig.click(10, y - 2, button)
      expect(rig.api.prompt.read().caret).toEqual({ offset: words.length })
      await rig.press("Z")
      expect(rig.text()).toBe(`${words}Z`)
    }, sizes)
  })
}

test("the wheel over selected text hides the cursor once its row is out of view", async () => {
  // `inside` turns bring the caret to the last row it shows on, one more takes it out.
  for (const [direction, back, key, from, caretLine, inside] of [
    ["up", "down", "\x1b[1;2A", lines.length, "line 198", 2],
    ["down", "up", "\x1b[1;2B", 0, "line 003", 2],
  ] as const)
    await withPrompt(async (rig) => {
      place(rig, lines, from, `selected-${direction}`)
      // Shift and an arrow, twice.
      await rig.press(key)
      await rig.press(key)
      const { y } = await rowOf(rig, caretLine)
      const selected = rig.api.prompt.read().caret
      expect(selected?.selection).toBeDefined()
      expect(rig.cursor().visible).toBe(true)
      for (let step = 0; step < inside; step++) await rig.scroll(10, y, direction)
      expect(await rig.settle()).toContain(caretLine)
      expect(rig.cursor().visible).toBe(true)
      await rig.scroll(10, y, direction)
      expect(await rig.settle()).not.toContain(caretLine)
      expect(rig.cursor().visible).toBe(false)
      for (let step = 0; step < 9; step++) await rig.scroll(10, y, direction)
      expect(rig.cursor().visible).toBe(false)
      expect(rig.api.prompt.read().caret).toEqual(selected)
      await rig.settle()
      for (let step = 0; step < 12; step++) await rig.scroll(10, y, back)
      expect(await rig.settle()).toContain(caretLine)
      expect(rig.cursor().visible).toBe(true)
    }, sizes)
})

test("a command picked with the mouse after the wheel scrolled the prompt completes at the caret", async () => {
  const commands = [{ name: "sample", description: "Sample command", template: "sample", source: "command", hints: [] }]
  await withPrompt(
    async (rig) => {
      place(rig, `\n${lines}`, 0)
      await rig.press("/sa")
      const menu = await rowOf(rig, "/sample")
      const { y } = await rowOf(rig, "draft line 003")
      for (let step = 0; step < 5; step++) await rig.scroll(10, y, "down")
      const scrolled = await rig.settle()
      expect(scrolled).not.toContain("draft line 003")
      expect(scrolled).toContain("/sample")
      expect(rig.api.prompt.read().caret).toEqual({ offset: 3 })
      await rig.click(menu.x + 1, menu.y)
      await rig.settle()
      expect(rig.text()).toBe(`/sample \n${lines}`)
      // The completed draft outlives this file in the process, and the next file's prompt would start with it.
      place(rig, "", 0, "wheel-clear")
      await rig.settle()
      expect(rig.text()).toBe("")
    },
    { ...sizes, fetch: (url) => (url.pathname === "/command" ? json(commands) : undefined) },
  )
})

test("a drag from the chat into the prompt leaves the caret where it was, also after the wheel", async () => {
  const chat = {
    info: { id: "msg_1", role: "user", agent: "build", model: { providerID: "test", modelID: "model" }, time: { created: 1 } },
    parts: [{ id: "prt_1", messageID: "msg_1", type: "text", text: "chat text" }],
  }
  for (const turns of [0, 6])
    await withPrompt(
      async (rig) => {
        place(rig, words, words.length, `drag-${turns}`)
        const { y } = await rowOf(rig, "w0500")
        for (let step = 0; step < turns; step++) await rig.scroll(10, y - 2, "up")
        const from = await rowOf(rig, "chat text")
        const before = rig.frame()
        const mouse = (button: number, x: number, y: number, end: "M" | "m" = "M") => rig.press(`\x1b[<${button};${x + 1};${y + 1}${end}`)
        await mouse(0, from.x, from.y)
        for (let row = from.y + 1; row < y; row++) await mouse(32, 20, row)
        expect(rig.renderer.getSelection()?.getSelectedText()).toContain(marks(before)[1])
        await mouse(0, 20, y - 1, "m")
        await rig.settle()
        expect(rig.api.prompt.read().caret).toEqual({ offset: words.length })
        // The chat has the focus after the drag; opening and closing find gives it back to the prompt.
        await rig.press("\x06")
        await wait(() => rig.frame().includes("Find in chat"))
        await rig.press("\x1b")
        await wait(() => rig.api.prompt.snapshot().focused)
        await rig.press("Z")
        expect(rig.text()).toBe(`${words}Z`)
      },
      {
        ...sizes,
        // The end of the drag copies, which must not reach the clipboard of the machine the test runs on.
        clipboard: { write: async () => {} },
        fetch: (url) => (url.pathname.endsWith("/message") && url.searchParams.has("limit") ? json([chat]) : undefined),
      },
    )
})
