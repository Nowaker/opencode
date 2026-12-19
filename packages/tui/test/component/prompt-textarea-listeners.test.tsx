import { expect, setDefaultTimeout, test } from "bun:test"
import { withPrompt } from "../fixture/prompt-app"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(30_000)

// Every keymap layer that targets the prompt textarea adds a "destroyed" listener to it. Past the emitter's limit,
// Node prints MaxListenersExceededWarning to stderr, over the composer of a running TUI (m2pro, vt-909).
test("the prompt textarea stays within its listener limit and its listeners do not grow with use", async () => {
  const warnings: string[] = []
  const onWarning = (warning: Error) => {
    if (warning.name === "MaxListenersExceededWarning") warnings.push(warning.message)
  }
  process.on("warning", onWarning)
  try {
    await withPrompt(async (rig) => {
      const input = rig.renderer.currentFocusedRenderable
      if (!input) throw new Error("the prompt textarea is not focused")
      expect(input.constructor.name).toBe("PromptTextareaRenderable")
      const mounted = input.listenerCount("destroyed")
      expect(mounted).toBeGreaterThan(0)
      expect(mounted).toBeLessThanOrEqual(input.getMaxListeners())

      for (let round = 0; round < 5; round++) {
        for (const char of "hello") await rig.press(char)
        await rig.press("/")
        await rig.settle()
        await rig.press("\x1b")
        await rig.press("\x03")
      }

      expect(input.listenerCount("destroyed")).toBe(mounted)
    })
    // Node emits the warning asynchronously, after the listener that crossed the limit was added.
    await new Promise((resolve) => setImmediate(resolve))
    expect(warnings).toEqual([])
  } finally {
    process.off("warning", onWarning)
  }
})
