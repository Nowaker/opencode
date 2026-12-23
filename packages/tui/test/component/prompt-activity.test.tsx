import { expect, setDefaultTimeout, spyOn, test } from "bun:test"
import type { TuiActivityEvent } from "@opencode-ai/plugin/tui"
import { withPrompt } from "../fixture/prompt-app"

setDefaultTimeout(30_000)

test("an observer that throws neither stops the typing nor the observer after it, and a stopped one hears nothing", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {})
  try {
    await withPrompt(async (rig) => {
      const activity = rig.api.activity
      if (!activity) throw new Error("Native activity observer unavailable")
      const heard: TuiActivityEvent[] = []
      const stopThrowing = activity.observe(() => {
        throw new Error("observer")
      })
      const stop = activity.observe((event) => heard.push(event))
      await rig.press("a")
      expect(rig.text()).toBe("a")
      expect(heard.map((event) => event.kind)).toEqual(["prompt-draft"])
      expect(errors.mock.calls).toEqual([["TUI activity observer failed"]])
      stopThrowing()
      stop()
      await rig.press("b")
      expect(rig.text()).toBe("ab")
      expect(heard).toHaveLength(1)
      expect(errors).toHaveBeenCalledTimes(1)
    })
  } finally {
    errors.mockRestore()
  }
})
