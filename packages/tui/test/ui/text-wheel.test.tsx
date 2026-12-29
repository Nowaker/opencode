/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import type { ScrollBoxRenderable, TextRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"

const lines = (name: string, count: number) => Array.from({ length: count }, (_, index) => `${name} ${index + 1}`).join("\n")

test("a text with fewer rows than it needs leaves the wheel to the scroll box it is in", async () => {
  let scroll!: ScrollBoxRenderable
  let squeezed!: TextRenderable
  const app = await testRender(
    () => (
      <scrollbox height={10} stickyScroll stickyStart="bottom" ref={(box: ScrollBoxRenderable) => (scroll = box)}>
        <text>{lines("above", 30)}</text>
        <text height={5} flexShrink={0} ref={(text: TextRenderable) => (squeezed = text)}>{lines("script", 30)}</text>
      </scrollbox>
    ),
    { width: 40, height: 10 },
  )
  try {
    await app.renderOnce()
    const bottom = scroll.scrollTop
    expect({ height: squeezed.height, needs: squeezed.scrollHeight }).toEqual({ height: 5, needs: 30 })
    for (let i = 0; i < 3; i++) await app.mockMouse.scroll(3, squeezed.y + 1, "down")
    await app.renderOnce()
    expect({ text: squeezed.scrollY, chat: scroll.scrollTop }).toEqual({ text: 0, chat: bottom })
    await app.mockMouse.scroll(3, squeezed.y + 1, "up")
    await app.renderOnce()
    expect(squeezed.scrollY).toBe(0)
    expect(scroll.scrollTop).toBeLessThan(bottom)
  } finally {
    app.renderer.destroy()
  }
})

test("a text in no scroll box still scrolls itself", async () => {
  let text!: TextRenderable
  const app = await testRender(
    () => <text height={5} ref={(target: TextRenderable) => (text = target)}>{lines("script", 30)}</text>,
    { width: 40, height: 10 },
  )
  try {
    await app.renderOnce()
    await app.mockMouse.scroll(3, 1, "down")
    expect(text.scrollY).toBeGreaterThan(0)
  } finally {
    app.renderer.destroy()
  }
})
