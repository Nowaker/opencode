import { expect, setDefaultTimeout, test } from "bun:test"
import { withPrompt, type PromptRig } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

const draft = Array.from({ length: 200 }, (_, index) => `draft line ${String(index + 1).padStart(3, "0")}`).join("\n")
const sizes = { width: 100, height: 24, config: { prompt: { max_height: 999 } } }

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

test("the wheel over a long prompt scrolls its text and leaves the caret where it was", async () => {
  await withPrompt(async (rig) => {
    place(rig, draft, draft.length)
    const { y } = await rowOf(rig, "draft line 200")
    expect(rig.cursor().visible).toBe(true)

    for (let step = 0; step < 3; step++) await rig.scroll(10, y, "up")
    const scrolled = await rig.settle()
    expect(scrolled).not.toContain("draft line 200")
    expect(scrolled).toContain("draft line 197")
    expect(rig.api.prompt.read().caret).toEqual({ offset: draft.length })
    expect(rig.cursor().visible).toBe(false)

    await rig.press("Z")
    expect(rig.text()).toBe(`${draft}Z`)
    expect(await rig.settle()).toContain("draft line 200Z")
    expect(rig.cursor().visible).toBe(true)
  }, sizes)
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

test("a command picked with the mouse after the wheel scrolled the prompt completes at the caret", async () => {
  const commands = [{ name: "sample", description: "Sample command", template: "sample", source: "command", hints: [] }]
  await withPrompt(
    async (rig) => {
      place(rig, `\n${draft}`, 0)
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
      expect(rig.text()).toBe(`/sample \n${draft}`)
      // The draft outlives this file in the process, and a tall one would cover a later file's transcript.
      place(rig, "", 0, "wheel-clear")
      await rig.settle()
      expect(rig.text()).toBe("")
    },
    { ...sizes, fetch: (url) => (url.pathname === "/command" ? json(commands) : undefined) },
  )
})
