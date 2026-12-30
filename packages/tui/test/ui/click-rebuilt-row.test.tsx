/** @jsxImportSource @opentui/solid */
import { expect, spyOn, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"

// An update that rebuilds a row removes the old one at once, while the screen shows it until the next frame.
async function mount() {
  const [version, setVersion] = createSignal(1)
  const events: string[] = []
  const app = await testRender(
    () => (
      <box height={4} onMouseDown={() => events.push("down")} onMouseUp={() => events.push("up")}>
        <Show when={version()} keyed>
          {(shown) => (
            <text onMouseDown={() => events.push(`row ${shown}`)} onMouseScroll={() => events.push(`wheel ${shown}`)}>
              the same words
            </text>
          )}
        </Show>
      </box>
    ),
    { width: 30, height: 4 },
  )
  app.renderer.pause()
  await app.renderOnce()
  return { ...app, events, rebuild: () => setVersion((value) => value + 1) }
}

test("a click on a row rebuilt since the last frame reaches the row that took its place", async () => {
  const app = await mount()
  try {
    app.rebuild()
    await app.mockMouse.click(3, 0, undefined, { delayMs: 0 })
    await app.renderOnce()
    expect(app.events).toEqual(["row 2", "down", "up"])
  } finally {
    app.renderer.destroy()
  }
})

test("a row rebuilt between press and release still gets the release", async () => {
  const app = await mount()
  try {
    await app.mockMouse.pressDown(3, 0)
    app.rebuild()
    await app.mockMouse.release(3, 0)
    await app.renderOnce()
    expect(app.events).toEqual(["row 1", "down", "up"])
  } finally {
    app.renderer.destroy()
  }
})

test("events behind one that waits for the frame keep their order", async () => {
  const app = await mount()
  try {
    app.rebuild()
    await Promise.all([app.mockMouse.scroll(3, 0, "down"), app.mockMouse.click(3, 3, undefined, { delayMs: 0 })])
    await app.renderOnce()
    expect(app.events).toEqual(["wheel 2", "down", "up"])
  } finally {
    app.renderer.destroy()
  }
})

test("losing the focus drops a press that waits for the frame, so its release is no click", async () => {
  const app = await mount()
  const clicks: boolean[] = []
  app.renderer.root.onMouseUp = () => clicks.push(app.renderer.pointerClick)
  try {
    app.rebuild()
    await app.mockMouse.pressDown(3, 0)
    app.renderer.stdin.emit("data", Buffer.from("\x1b[O"))
    await app.mockMouse.release(3, 0)
    await app.renderOnce()
    expect(clicks).toEqual([false])
  } finally {
    app.renderer.destroy()
  }
})

test("a handler that throws keeps neither the frame nor the events behind it", async () => {
  const app = await mount()
  const errors = spyOn(console, "error").mockImplementation(() => {})
  app.renderer.root.onMouseDown = () => {
    throw new Error("handler failed")
  }
  try {
    app.rebuild()
    await app.mockMouse.click(3, 0, undefined, { delayMs: 0 })
    await app.renderOnce()
    expect(app.events).toEqual(["row 2", "down", "up"])
    expect(errors).toHaveBeenCalledTimes(1)
  } finally {
    errors.mockRestore()
    app.renderer.destroy()
  }
})
