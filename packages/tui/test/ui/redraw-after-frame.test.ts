import { TextRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { expect, test } from "bun:test"

test("a change made as soon as a frame is drawn is drawn too", async () => {
  const setup = await createTestRenderer({ width: 10, height: 1, useThread: false })
  try {
    const text = new TextRenderable(setup.renderer, { content: "before" })
    setup.renderer.root.add(text)
    const drawn = () => new Promise<void>((resolve) => setup.renderer.once("frame", () => resolve()))
    await setup.renderer.idle()
    const frame = drawn()
    setup.renderer.requestRender()
    // Goes on right after the frame, before anything else can run.
    await frame
    const next = drawn()
    text.content = "after"
    await Promise.race([next, Bun.sleep(2_000)])
    expect(setup.captureCharFrame().trim()).toBe("after")
  } finally {
    setup.renderer.destroy()
  }
})
